import contextlib
import importlib.util
import io
import os
import unittest
from pathlib import Path

os.environ.update({
    'SUPABASE_URL': 'https://example.supabase.co',
    'SUPABASE_SERVICE_ROLE_KEY': 'sb_secret_test_only',
    'STRATO_SMTP_USER': 'vfb-app@vfb-groetzingen.de',
    'STRATO_SMTP_PASSWORD': 'test-only',
})

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'send_mail_composer.py'
spec = importlib.util.spec_from_file_location('mail_composer_mailer', SCRIPT)
mailer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mailer)


class MailComposerMailerTests(unittest.TestCase):
    def message_item(self):
        return {
            'id': 'e62a1f2c-5f91-4c7f-b8ef-18e9bd42b882',
            'to_addresses': ['to@example.org'],
            'cc_addresses': ['cc@example.org'],
            'bcc_addresses': ['blind@example.org'],
            'sender_display_name': 'VfB Grötzingen',
            'reply_to_email': 'vorstand@example.org',
            'subject': 'Information',
            'body_text': 'Hallo\n\nMit Grüßen',
        }

    def test_bcc_is_only_in_smtp_envelope_not_a_message_header(self):
        message, envelope = mailer.build_message(self.message_item())
        self.assertEqual(envelope, ['to@example.org', 'cc@example.org', 'blind@example.org'])
        self.assertIsNone(message['Bcc'])
        self.assertEqual(str(message['To']), 'to@example.org')
        self.assertEqual(str(message['Cc']), 'cc@example.org')
        self.assertEqual(str(message['Reply-To']), 'vorstand@example.org')
        self.assertIn('vfb-app@vfb-groetzingen.de', str(message['From']))

    def test_cc_only_or_bcc_only_uses_undisclosed_recipients_header(self):
        item = self.message_item()
        item['to_addresses'] = []
        message, envelope = mailer.build_message(item)
        self.assertEqual(str(message['To']), 'undisclosed-recipients:;')
        self.assertIsNone(message['Bcc'])
        self.assertIn('blind@example.org', envelope)

    def test_message_body_is_plain_text_and_html_escaped(self):
        item = self.message_item()
        item['body_text'] = '<script>alert(1)</script>\n\nGrüße'
        message, _ = mailer.build_message(item)
        bodies = list(message.iter_parts())
        html_body = bodies[1].get_content()
        self.assertIn('&lt;script&gt;', html_body)
        self.assertNotIn('<script>', html_body)

    def test_rejects_duplicate_and_invalid_recipients_and_header_injection(self):
        item = self.message_item()
        item['bcc_addresses'] = ['TO@example.org']
        with self.assertRaisesRegex(RuntimeError, 'Doppelte'):
            mailer.build_message(item)
        item = self.message_item()
        item['subject'] = 'Hi\nBcc: other@example.org'
        with self.assertRaisesRegex(RuntimeError, 'Betreff'):
            mailer.build_message(item)
        item = self.message_item()
        item['to_addresses'] = ['broken-address']
        with self.assertRaisesRegex(RuntimeError, 'Empfängeradresse'):
            mailer.build_message(item)

    def test_enforces_attachment_count_size_and_filename_safety(self):
        item = self.message_item()
        six_files = [
            {'filename': f'{index}.pdf', 'mime_type': 'application/pdf', 'content': b'x'}
            for index in range(6)
        ]
        with self.assertRaisesRegex(RuntimeError, 'fünf'):
            mailer.build_message(item, six_files)
        too_large = [{'filename': 'large.pdf', 'mime_type': 'application/pdf', 'content': b'x' * (mailer.MAX_ATTACHMENT_BYTES + 1)}]
        with self.assertRaisesRegex(RuntimeError, '5 MB'):
            mailer.build_message(item, too_large)
        unsafe = [{'filename': 'bad\nname.pdf', 'mime_type': 'application/pdf', 'content': b'x'}]
        with self.assertRaisesRegex(RuntimeError, 'Mailanhang'):
            mailer.build_message(item, unsafe)

    def test_cleanup_keeps_database_row_when_storage_removal_fails(self):
        original_delete = mailer.delete_storage_object
        original_api = mailer.api
        calls = []
        mailer.delete_storage_object = lambda path: (_ for _ in ()).throw(RuntimeError('storage unavailable')) if path == 'failed' else None
        mailer.api = lambda method, path, body=None, prefer=None: calls.append((method, path))
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                mailer.cleanup_upload_rows([
                    {'id': 'e62a1f2c-5f91-4c7f-b8ef-18e9bd42b882', 'storage_path': 'failed'},
                    {'id': 'b78484bf-a1ca-4fd8-89ef-b027b3ae02bf', 'storage_path': 'removed'},
                ])
        finally:
            mailer.delete_storage_object = original_delete
            mailer.api = original_api
        self.assertEqual(len(calls), 1)
        self.assertIn('b78484bf-a1ca-4fd8-89ef-b027b3ae02bf', calls[0][1])
        self.assertNotIn('e62a1f2c-5f91-4c7f-b8ef-18e9bd42b882', calls[0][1])


if __name__ == '__main__':
    unittest.main()
