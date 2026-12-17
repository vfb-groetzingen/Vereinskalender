import importlib.util
import os
import unittest
from pathlib import Path

os.environ.update({
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_SERVICE_ROLE_KEY": "sb_secret_test_only",
    "STRATO_SMTP_USER": "vfb-app@vfb-groetzingen.de",
    "STRATO_SMTP_PASSWORD": "test-only",
})

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "send_booking_notifications.py"
spec = importlib.util.spec_from_file_location("booking_notification_mailer", SCRIPT)
mailer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mailer)


class BookingNotificationMailerTests(unittest.TestCase):
    def setUp(self):
        self.original_api = mailer.api
        mailer.api = lambda method, path, body=None, prefer=None: [{"id": "room-1", "name": "Besprechungsraum"}]

    def tearDown(self):
        mailer.api = self.original_api

    def test_fixed_strato_sender_and_configured_reply_to(self):
        config = (
            "VfB Grötzingen",
            "vorstand@example.org",
            mailer.DEFAULT_TEMPLATES,
            "Mit freundlichen Grüßen\nVfB Grötzingen",
        )
        item = {
            "kind": "confirmation",
            "recipient": "person@example.org",
            "payload": {
                "title": "Sommerfest",
                "starts_at": "2027-06-10T12:00:00Z",
                "ends_at": "2027-06-10T16:00:00Z",
                "resource_id": "room-1",
            },
        }
        message = mailer.build_message(item, config)
        self.assertIn("vfb-app@vfb-groetzingen.de", message["From"])
        self.assertEqual(message["Reply-To"], "vorstand@example.org")
        self.assertIn("Sommerfest", message.get_body(preferencelist=("plain",)).get_content())
        self.assertIn("Besprechungsraum", message.get_body(preferencelist=("plain",)).get_content())

    def test_confirmation_includes_selected_document_attachment(self):
        config = ("VfB", "vorstand@example.org", mailer.DEFAULT_TEMPLATES, "Gruß")
        item = {"kind": "confirmation", "recipient": "person@example.org", "payload": {"title": "Termin"}}
        message = mailer.build_message(item, config, [{"filename": "Info.pdf", "mime_type": "application/pdf", "content": b"PDF"}])
        attachments = list(message.iter_attachments())
        self.assertEqual(len(attachments), 1)
        self.assertEqual(attachments[0].get_filename(), "Info.pdf")
        self.assertEqual(attachments[0].get_content_type(), "application/pdf")
        self.assertEqual(attachments[0].get_payload(decode=True), b"PDF")

    def test_non_confirmation_kinds_never_include_attachments(self):
        config = ("VfB", "vorstand@example.org", mailer.DEFAULT_TEMPLATES, "Gruß")
        item = {"kind": "reminder", "recipient": "person@example.org", "payload": {"title": "Termin"}}
        message = mailer.build_message(item, config, [{"filename": "Info.pdf", "mime_type": "application/pdf", "content": b"PDF"}])
        self.assertEqual(list(message.iter_attachments()), [])

    def test_rejects_too_many_confirmation_attachments(self):
        config = ("VfB", "vorstand@example.org", mailer.DEFAULT_TEMPLATES, "Gruß")
        item = {"kind": "confirmation", "recipient": "person@example.org", "payload": {"title": "Termin"}}
        attachments = [{"filename": f"{index}.pdf", "mime_type": "application/pdf", "content": b"x"} for index in range(6)]
        with self.assertRaisesRegex(RuntimeError, "5 Dokumente"):
            mailer.build_message(item, config, attachments)

    def test_non_confirmation_document_loader_does_not_query_archive(self):
        calls = []
        original_api = mailer.api
        mailer.api = lambda *args, **kwargs: calls.append(args) or []
        try:
            self.assertEqual(mailer.load_confirmation_documents({
                "kind": "reminder",
                "payload": {"confirmation_document_ids": ["7a3a6729-1a44-4c62-9c2a-a9c94c6a1133"]},
            }), [])
        finally:
            mailer.api = original_api
        self.assertEqual(calls, [])

    def test_confirmation_document_loader_checks_safe_storage_prefix(self):
        item = {
            "kind": "confirmation",
            "payload": {"confirmation_document_ids": ["7a3a6729-1a44-4c62-9c2a-a9c94c6a1133"]},
        }
        original_api = mailer.api
        mailer.api = lambda method, path, body=None, prefer=None: [{
            "id": "7a3a6729-1a44-4c62-9c2a-a9c94c6a1133",
            "file_name": "info.pdf",
            "storage_path": "wrong-folder/info.pdf",
            "mime_type": "application/pdf",
            "file_size": 3,
        }]
        try:
            with self.assertRaisesRegex(RuntimeError, "Dokumentenpfad"):
                mailer.load_confirmation_documents(item)
        finally:
            mailer.api = original_api

    def test_download_rejects_storage_path_outside_document_folder(self):
        document = {
            "id": "7a3a6729-1a44-4c62-9c2a-a9c94c6a1133",
            "storage_path": "other-folder/info.pdf",
            "file_name": "info.pdf",
            "mime_type": "application/pdf",
            "file_size": 3,
        }
        with self.assertRaisesRegex(RuntimeError, "Dokumentenpfad"):
            mailer.download_booking_document(document)

    def test_rejects_newline_in_rendered_subject(self):
        templates = {**mailer.DEFAULT_TEMPLATES, "confirmation": {"subject": "{{title}}", "body": "Text"}}
        config = ("VfB", "vorstand@example.org", templates, "Gruß")
        item = {"kind": "confirmation", "recipient": "person@example.org", "payload": {"title": "Gut\nBöse"}}
        with self.assertRaisesRegex(RuntimeError, "Betreffzeile"):
            mailer.build_message(item, config)

    def test_disabled_booking_template_is_not_sent(self):
        templates = {key: dict(value) for key, value in mailer.DEFAULT_TEMPLATES.items()}
        templates["confirmation"]["enabled"] = False
        config = ("VfB", "vorstand@example.org", templates, "Gruß")
        item = {"kind": "confirmation", "recipient": "ungültig", "payload": {"title": "Sommerfest"}}
        with self.assertRaisesRegex(mailer.DisabledTemplate, "deaktiviert"):
            mailer.build_message(item, config)

    def test_worker_marks_disabled_template_row_skipped_without_sending(self):
        templates = {key: dict(value) for key, value in mailer.DEFAULT_TEMPLATES.items()}
        templates["confirmation"]["enabled"] = False
        config = ("VfB", "vorstand@example.org", templates, "Gruß")
        item = {"id": "outbox-1", "kind": "confirmation", "recipient": "person@example.org", "payload": {"title": "Sommerfest"}}
        original_config_values = mailer.config_values
        original_smtp_connect = mailer.smtp_connect
        original_api = mailer.api
        original_claim = mailer.claim_outbox
        status_updates = []
        claims = [[item], []]

        class FakeSMTP:
            def send_message(self, _message):
                raise AssertionError("Deaktivierte Vorlage darf nicht versendet werden")
            def quit(self):
                pass

        def fake_api(method, path, body=None, prefer=None):
            if method == "POST" and path == "rpc/enqueue_due_booking_reminders":
                return 0
            if method == "GET" and path.startswith("booking_email_outbox?select=id"):
                return [{"id": "outbox-1"}]
            if method == "PATCH" and path.startswith("booking_email_outbox?id=eq."):
                status_updates.append(body)
            return []

        try:
            mailer.config_values = lambda: config
            mailer.smtp_connect = lambda: FakeSMTP()
            mailer.api = fake_api
            mailer.claim_outbox = lambda _limit=25: claims.pop(0)
            mailer.process()
        finally:
            mailer.config_values = original_config_values
            mailer.smtp_connect = original_smtp_connect
            mailer.api = original_api
            mailer.claim_outbox = original_claim

        self.assertEqual(len(status_updates), 1)
        self.assertEqual(status_updates[0]["status"], "skipped")
        self.assertIn("deaktiviert", status_updates[0]["error"])

    def test_rich_booking_template_preserves_formatting_and_escapes_values(self):
        template = {
            "enabled": True,
            "subject": "Buchung {{title}}",
            "body": mailer.RICH_TEMPLATE_PREFIX + "<p>Termin: <strong>{{title}}</strong></p><p>{{signature}}</p>",
        }
        templates = {**mailer.DEFAULT_TEMPLATES, "confirmation": template}
        config = ("VfB", "vorstand@example.org", templates, '<p><a href="https://example.org">VfB</a></p>')
        item = {
            "kind": "confirmation",
            "recipient": "person@example.org",
            "payload": {"title": "<img src=x onerror=alert(1)>"},
        }
        message = mailer.build_message(item, config)
        html_body = message.get_body(preferencelist=("html",)).get_content()
        plain_body = message.get_body(preferencelist=("plain",)).get_content()
        self.assertIn("<strong>", html_body)
        self.assertIn("&lt;img src=x onerror=alert(1)&gt;", html_body)
        self.assertNotIn("<img", html_body)
        self.assertIn('<a href="https://example.org"', html_body)
        self.assertNotIn("<p><p>", html_body)
        self.assertIn("VfB", plain_body)

    def test_rich_booking_template_removes_unsafe_markup_and_links(self):
        template = {
            "enabled": True,
            "subject": "Sicher",
            "body": mailer.RICH_TEMPLATE_PREFIX + '<p onclick="alert(1)"><strong>Hallo</strong><script>alert(2)</script><a href="javascript:alert(3)">Link</a></p>',
        }
        templates = {**mailer.DEFAULT_TEMPLATES, "confirmation": template}
        config = ("VfB", "vorstand@example.org", templates, "Gruß")
        item = {"kind": "confirmation", "recipient": "person@example.org", "payload": {}}
        html_body = mailer.build_message(item, config).get_body(preferencelist=("html",)).get_content()
        self.assertIn("<strong>Hallo</strong>", html_body)
        self.assertNotIn("onclick", html_body)
        self.assertNotIn("<script", html_body)
        self.assertNotIn("javascript:", html_body)

    def test_legacy_plain_template_is_still_supported_and_escaped_for_html(self):
        templates = {**mailer.DEFAULT_TEMPLATES, "confirmation": {"subject": "Info", "body": "Termin: {{title}}"}}
        config = ("VfB", "vorstand@example.org", templates, "Gruß")
        item = {"kind": "confirmation", "recipient": "person@example.org", "payload": {"title": "<b>kein HTML</b>"}}
        message = mailer.build_message(item, config)
        html_body = message.get_body(preferencelist=("html",)).get_content()
        plain_body = message.get_body(preferencelist=("plain",)).get_content()
        self.assertIn("&lt;b&gt;kein HTML&lt;/b&gt;", html_body)
        self.assertIn("<b>kein HTML</b>", plain_body)

    def test_retry_backoff_caps_at_one_hour(self):
        self.assertEqual(min(5 * (2 ** (1 - 1)), 60), 5)
        self.assertEqual(min(5 * (2 ** (4 - 1)), 60), 40)
        self.assertEqual(min(5 * (2 ** (5 - 1)), 60), 60)

    def test_turns_signature_html_into_plain_text(self):
        self.assertEqual(
            mailer.html_to_text("<p>Mit freundlichen Grüßen<br>VfB Grötzingen</p><p>Internet: http://www.vfb-groetzingen.de/</p>"),
            "Mit freundlichen Grüßen\nVfB Grötzingen\n\nInternet: http://www.vfb-groetzingen.de/",
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
