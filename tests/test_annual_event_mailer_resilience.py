import datetime as dt
import io
import json
import smtplib
import unittest
from email.utils import format_datetime
from unittest import mock
from urllib.error import HTTPError, URLError

from test_annual_event_mailer import mailer


def http_error(code, payload=b'{}', headers=None):
    return HTTPError('https://example.invalid', code, 'test', headers or {}, io.BytesIO(payload))


class Response:
    def __init__(self, value=None):
        self.value = value if value is not None else []
    def __enter__(self):
        return self
    def __exit__(self, *args):
        pass
    def read(self):
        return json.dumps(self.value).encode()


class ReadRetryTests(unittest.TestCase):
    def test_522_json_wait_and_success(self):
        error = http_error(522, b'{"retry_after":120,"ray_id":"abc-123"}')
        with mock.patch.object(mailer, 'urlopen', side_effect=[error, Response([{'ok': True}])]) as op, \
             mock.patch.object(mailer.time, 'sleep') as sleep:
            self.assertEqual(mailer.api('GET', 'events'), [{'ok': True}])
        self.assertEqual(op.call_count, 2)
        sleep.assert_called_once_with(120)

    def test_budget_and_429_retry_header(self):
        errors = [http_error(429, headers={'Retry-After': '12'}) for _ in range(3)]
        with mock.patch.object(mailer, 'urlopen', side_effect=errors) as op, \
             mock.patch.object(mailer.time, 'sleep') as sleep:
            with self.assertRaises(mailer.SupabaseAPIError):
                mailer.api('GET', 'events')
        self.assertEqual(op.call_count, 3)
        self.assertEqual([x.args[0] for x in sleep.call_args_list], [12, 15])

    def test_5xx_and_network_timeouts_are_retried(self):
        with mock.patch.object(mailer, 'urlopen', side_effect=[http_error(503), URLError(TimeoutError()), Response()]) as op, \
             mock.patch.object(mailer.time, 'sleep') as sleep:
            self.assertEqual(mailer.api('GET', 'events'), [])
        self.assertEqual(op.call_count, 3)
        self.assertEqual([x.args[0] for x in sleep.call_args_list], [5, 15])

    def test_permanent_4xx_is_not_retried(self):
        with mock.patch.object(mailer, 'urlopen', side_effect=http_error(403)) as op, \
             mock.patch.object(mailer.time, 'sleep') as sleep:
            with self.assertRaises(mailer.SupabaseAPIError):
                mailer.api('GET', 'events')
        self.assertEqual(op.call_count, 1)
        sleep.assert_not_called()

    def test_mutations_and_rpc_never_replay_on_network_or_http_error(self):
        for method, path in [('POST', 'rpc/claim_annual_email_test_request'), ('POST', 'table'), ('PATCH', 'table')]:
            for make_error in [lambda: URLError(TimeoutError()), lambda: http_error(522)]:
                with self.subTest(method=method, path=path), \
                     mock.patch.object(mailer, 'urlopen', side_effect=make_error()) as op, \
                     mock.patch.object(mailer.time, 'sleep') as sleep:
                    with self.assertRaises(mailer.SupabaseAPIError):
                        mailer.api(method, path, {})
                    self.assertEqual(op.call_count, 1)
                    sleep.assert_not_called()

    def test_large_hint_stops_instead_of_waiting_less(self):
        with mock.patch.object(mailer, 'urlopen', side_effect=http_error(522, b'{"retry_after":181}')) as op, \
             mock.patch.object(mailer.time, 'sleep') as sleep:
            with self.assertRaises(mailer.SupabaseAPIError):
                mailer.api('GET', 'events')
        self.assertEqual(op.call_count, 1)
        sleep.assert_not_called()

    def test_http_date_hint_is_interpreted(self):
        future = dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=100)
        seconds = mailer.retry_after_seconds({'Retry-After': format_datetime(future, usegmt=True)}, '{}')
        self.assertGreater(seconds, 98)
        self.assertLessEqual(seconds, 100)

    def test_html_522_is_not_in_error_message(self):
        with mock.patch.object(mailer, 'urlopen', side_effect=http_error(522, b'<html>provider error</html>')):
            with mock.patch.object(mailer.time, 'sleep'):
                with self.assertRaises(mailer.SupabaseAPIError) as cm:
                    mailer.api('GET', 'events')
        self.assertNotIn('<html>', str(cm.exception))


class SmtpAndQueueTests(unittest.TestCase):
    event = {'id': 'e1', 'title': 'Termin', 'active': True, 'reminder_enabled': True,
             'subject': 'Hallo', 'body_html': '<p>Text</p>', 'recipients': ['one@example.org', 'two@example.org'],
             'assets': [], 'document_ids': []}
    date = dt.date(2026, 6, 10)

    def regular(self, send_effect=None, upsert_effect=None):
        smtp = mock.Mock()
        smtp.send_message.side_effect = send_effect
        if send_effect is None:
            smtp.send_message.return_value = {}
        statuses = []
        def write(_event, _date, _recipient, status, *args, **kwargs):
            statuses.append(status)
            if upsert_effect:
                upsert_effect(status)
        with mock.patch.object(mailer, 'previous_delivery_statuses', return_value=[]), \
             mock.patch.object(mailer, 'upsert_delivery', side_effect=write), \
             mock.patch.object(mailer, 'load_event_documents', return_value=[]), \
             mock.patch.object(mailer, 'event_signature_html', return_value=''):
            result = mailer.send_event_recipients(self.event, self.date, smtp)
        return statuses, result, smtp

    def test_uncertain_smtp_does_not_mark_failed_or_continue(self):
        statuses, failures, smtp = self.regular(TimeoutError('connection lost'))
        self.assertEqual(statuses, ['sending'])
        self.assertEqual(smtp.send_message.call_count, 1)
        self.assertTrue(failures[0]['stop_batch'])
        self.assertIn('unklar', failures[0]['error'])

    def test_accepted_but_sent_write_lost_does_not_mark_failed_or_continue(self):
        def fail_sent(status):
            if status == 'sent':
                raise TimeoutError('response lost')
        statuses, failures, smtp = self.regular(upsert_effect=fail_sent)
        self.assertEqual(statuses, ['sending', 'sent'])
        self.assertEqual(smtp.send_message.call_count, 1)
        self.assertTrue(failures[0]['stop_batch'])
        self.assertIn('angenommen', failures[0]['error'])

    def test_explicit_rejection_marked_failed(self):
        statuses, failures, _ = self.regular(smtplib.SMTPDataError(550, b'not accepted'))
        self.assertEqual(statuses, ['sending', 'failed', 'sending', 'failed'])
        self.assertFalse(failures[0]['stop_batch'])

    def run_test_queue(self, smtp_effect=None, fail_sent=False):
        request = {'id': 'req-1', 'event_id': 'e1', 'recipient': 'one@example.org'}
        event = {'id': 'e1', 'subject': 'Hallo', 'body_html': 'Text', 'assets': [], 'document_ids': []}
        smtp = mock.Mock()
        smtp.send_message.side_effect = smtp_effect
        if smtp_effect is None:
            smtp.send_message.return_value = {}
        writes = []
        def update(req_id, status, *args, **kwargs):
            writes.append(status)
            if fail_sent and status == 'sent':
                raise TimeoutError('response lost')
        def api(method, path, *args):
            return [event] if path.startswith('annual_email_events?') else [{'id': 'req-1'}]
        with mock.patch.object(mailer, 'alert_stale_test_requests'), \
             mock.patch.object(mailer, 'api', side_effect=api), \
             mock.patch.object(mailer, 'smtp_connect', return_value=smtp), \
             mock.patch.object(mailer, 'claim_test_request', side_effect=[request, None]) as claim, \
             mock.patch.object(mailer, 'update_test_request', side_effect=update), \
             mock.patch.object(mailer, 'load_event_documents', return_value=[]), \
             mock.patch.object(mailer, 'build_message', return_value=object()), \
             mock.patch.object(mailer, 'notify_admin_failure') as notify:
            mailer.process_test_requests()
        return writes, smtp, claim, notify

    def test_testmail_timeout_leaves_sending_and_stops_claiming(self):
        writes, smtp, claim, notify = self.run_test_queue(TimeoutError('lost'))
        self.assertEqual(writes, ['sending'])
        self.assertEqual(smtp.send_message.call_count, 1)
        self.assertEqual(claim.call_count, 1)
        notify.assert_called_once()

    def test_testmail_sent_response_lost_never_failed_and_stops_claiming(self):
        writes, smtp, claim, notify = self.run_test_queue(fail_sent=True)
        self.assertEqual(writes, ['sending', 'sent'])
        self.assertEqual(smtp.send_message.call_count, 1)
        self.assertEqual(claim.call_count, 1)
        notify.assert_called_once()

    def test_testmail_rejection_marks_failed(self):
        writes, _, claim, _ = self.run_test_queue(smtplib.SMTPDataError(550, b'no'))
        self.assertEqual(writes, ['sending', 'failed'])
        self.assertEqual(claim.call_count, 2)

    def test_claim_response_lost_is_not_claimed_again(self):
        with mock.patch.object(mailer, 'alert_stale_test_requests'), \
             mock.patch.object(mailer, 'api', return_value=[{'id': 'req-1'}]), \
             mock.patch.object(mailer, 'smtp_connect') as connect, \
             mock.patch.object(mailer, 'claim_test_request', side_effect=mailer.SupabaseAPIError('lost')) as claim:
            with self.assertRaises(mailer.SupabaseAPIError):
                mailer.process_test_requests()
        claim.assert_called_once()
        connect.return_value.send_message.assert_not_called()

    def test_main_stops_other_events_after_uncertain_send(self):
        event = dict(self.event, recurrence='annual', email_on_date=True, event_month=6, event_day=10)
        class FixedDateTime(dt.datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 6, 10, 9, 0, tzinfo=tz)
        with mock.patch.object(mailer.dt, 'datetime', FixedDateTime), \
             mock.patch.object(mailer.sys, 'argv', ['mailer']), \
             mock.patch.object(mailer, 'alert_stale_deliveries'), \
             mock.patch.object(mailer, 'api', return_value=[event, dict(event, id='e2')]), \
             mock.patch.object(mailer, 'smtp_connect'), \
             mock.patch.object(mailer, 'send_event_recipients', return_value=[{'stop_batch': True}]) as send, \
             mock.patch.object(mailer, 'notify_admin_failure') as notify:
            mailer.main()
        send.assert_called_once()
        notify.assert_called_once()

    def test_testmail_smtp_connect_failure_is_safe_to_mark_failed(self):
        request = {'id': 'req-1', 'recipient': 'a@example.org'}
        with mock.patch.object(mailer, 'alert_stale_test_requests'), \
             mock.patch.object(mailer, 'api', return_value=[{'id': 'req-1'}]), \
             mock.patch.object(mailer, 'smtp_connect', side_effect=TimeoutError('connect')), \
             mock.patch.object(mailer, 'claim_test_request', side_effect=[request, None]), \
             mock.patch.object(mailer, 'update_test_request') as update:
            mailer.process_test_requests()
        self.assertEqual(update.call_args.args[1], 'failed')

    def test_alert_itself_is_not_blindly_resent_after_timeout(self):
        smtp = mock.Mock()
        smtp.send_message.side_effect = TimeoutError('unknown')
        with mock.patch.object(mailer, 'smtp_connect') as connect:
            self.assertFalse(mailer.notify_admin_failure([{'error': 'x'}], smtp=smtp))
        self.assertEqual(smtp.send_message.call_count, 1)
        connect.assert_not_called()

    def test_generic_messages_use_workflow_without_fake_event(self):
        for workflow in ['Testmails für jährliche Ereignisse', 'Jährliche Ereignis-E-Mails']:
            body = mailer.build_admin_failure_message([{'workflow': workflow, 'error': 'Fehler'}]).get_content()
            self.assertIn(workflow, body)
            self.assertNotIn('Ereignis ohne Namen', body)
            self.assertNotIn('Empfänger:', body)

    def test_stale_delivery_alert_and_hour_cooldown(self):
        now = dt.datetime.now(dt.timezone.utc)
        rows = [dict(id=1, event_id='e1', event_title='Termin', event_date='2026-01-01', occurrence_year=2026,
                     recipient='old@example.org', status='sending', delivery_kind='reminder', last_notified_at=None),
                dict(id=2, event_id='e2', event_title='Termin', event_date='2026-01-01', occurrence_year=2026,
                     recipient='recent@example.org', status='sending', delivery_kind='reminder',
                     last_notified_at=(now - dt.timedelta(minutes=30)).isoformat())]
        with mock.patch.object(mailer, 'paged_get', return_value=rows), \
             mock.patch.object(mailer, 'notify_admin_failure') as notify:
            mailer.alert_stale_deliveries()
        notices = notify.call_args.args[0]
        self.assertEqual([r['recipient'] for r in notices], ['old@example.org'])
        self.assertIn('manuell prüfen', notices[0]['error'])

    def test_stale_test_cooldown_and_conditional_marker(self):
        now = dt.datetime.now(dt.timezone.utc)
        rows = [{'id': 'a', 'recipient': 'a@example.org', 'updated_at': (now-dt.timedelta(minutes=20)).isoformat(), 'error': None},
                {'id': 'b', 'recipient': 'b@example.org', 'updated_at': (now-dt.timedelta(minutes=20)).isoformat(), 'error': mailer.TEST_ALERT_MARKER},
                {'id': 'c', 'recipient': 'c@example.org', 'updated_at': (now-dt.timedelta(hours=2)).isoformat(), 'error': mailer.TEST_ALERT_MARKER}]
        with mock.patch.object(mailer, 'paged_get', return_value=rows), \
             mock.patch.object(mailer, 'notify_admin_failure') as notify:
            mailer.alert_stale_test_requests()
        self.assertEqual([r['test_request_id'] for r in notify.call_args.args[0]], ['a', 'c'])
        with mock.patch.object(mailer, 'api') as api:
            mailer.mark_test_admin_notified('a')
        self.assertIn('status=eq.sending', api.call_args.args[1])
        self.assertEqual(api.call_args.args[2]['error'], mailer.TEST_ALERT_MARKER)

    def test_pagination_covers_over_100_stale_entries(self):
        page = [{'id': n} for n in range(100)]
        with mock.patch.object(mailer, 'api', side_effect=[page, [{'id': 100}]]) as api:
            rows = mailer.paged_get('table?status=eq.sending')
        self.assertEqual(len(rows), 101)
        self.assertIn('offset=100', api.call_args.args[1])


if __name__ == '__main__':
    unittest.main()
