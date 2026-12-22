#!/usr/bin/env python3
"""Send annual event emails on their due date, with frequent retry checks."""
import datetime as dt
import email.policy
import html
from html.parser import HTMLParser
import json
import os
import re
import smtplib
import ssl
import sys
import time
from email.message import EmailMessage
from email.utils import formataddr, parsedate_to_datetime
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

MAX_BYTES = 5 * 1024 * 1024
STALE_SENDING_AFTER = dt.timedelta(minutes=15)
ADMIN_ALERT_COOLDOWN = dt.timedelta(hours=1)
RETRYABLE_HTTP_CODES = {429, 500, 502, 503, 504, 520, 521, 522, 523, 524}
READ_RETRY_DELAYS = (5, 15)
MAX_RETRY_WAIT_SECONDS = 180
TEST_ALERT_MARKER = "Unklarer Testmail-Versand; Admin informiert."
TZ = ZoneInfo("Europe/Berlin")
FROM_EMAIL = "vfb-app@vfb-groetzingen.de"
FROM_NAME = "VfB Grötzingen (Kalender)"
ADMIN_ALERT_EMAIL = "admin@vfb-groetzingen.de"
DEFAULT_SIGNATURE_HTML = "<p>Mit freundlichen Grüßen<br>VfB Grötzingen</p><p>Internet: <a href=\"http://www.vfb-groetzingen.de/\">http://www.vfb-groetzingen.de/</a></p>"
ALLOWED_TAGS = {"p", "div", "br", "b", "strong", "i", "em", "u", "ul", "ol", "li", "h2", "h3", "blockquote", "a", "img"}


def required_env(name):
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"GitHub Secret fehlt: {name}")
    return value


SUPABASE_URL = required_env("SUPABASE_URL").rstrip("/")
SERVICE_KEY = required_env("SUPABASE_SERVICE_ROLE_KEY")
SMTP_USER = required_env("STRATO_SMTP_USER")
SMTP_PASSWORD = required_env("STRATO_SMTP_PASSWORD")
if SMTP_USER.casefold() != FROM_EMAIL.casefold():
    raise RuntimeError(f"STRATO_SMTP_USER muss das authentifizierte Postfach {FROM_EMAIL} sein.")


def api_headers():
    headers = {"apikey": SERVICE_KEY}
    # New Supabase secret API keys are not JWTs: send them only as apikey.
    # The legacy service_role key is a JWT and also belongs in Authorization.
    if not SERVICE_KEY.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {SERVICE_KEY}"
    return headers


class SupabaseAPIError(RuntimeError):
    """A failed database request."""


def retry_after_seconds(headers, detail):
    """Respect Retry-After and the JSON retry_after hint, without retrying too early."""
    waits = []
    value = headers.get("Retry-After") if headers else None
    if value:
        try:
            waits.append(max(0, float(value)))
        except (ValueError, TypeError):
            try:
                when = parsedate_to_datetime(value)
                if when.tzinfo is None:
                    when = when.replace(tzinfo=dt.timezone.utc)
                waits.append(max(0, (when - dt.datetime.now(dt.timezone.utc)).total_seconds()))
            except (ValueError, TypeError, OverflowError):
                pass
    try:
        payload = json.loads(detail)
        hint = payload.get("retry_after") if isinstance(payload, dict) else None
        if isinstance(hint, (int, float)) and not isinstance(hint, bool):
            waits.append(max(0, float(hint)))
    except (ValueError, TypeError):
        pass
    return max(waits, default=0)


def describe_http_error(code, detail):
    if code in RETRYABLE_HTTP_CODES:
        description = f"Supabase API {code}: Dienst oder Verbindung vorübergehend nicht verfügbar"
        try:
            obj = json.loads(detail)
            ray = obj.get("ray_id") if isinstance(obj, dict) else None
            if ray and re.fullmatch(r"[A-Za-z0-9-]{1,64}", str(ray)):
                description += f" (Referenz {ray})"
        except (ValueError, TypeError):
            pass
        return description + "."
    # Permanent API errors often contain a useful database/schema message.
    return f"Supabase API {code}: {detail[:500]}"


def api(method, path, body=None, prefer=None):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {**api_headers(), "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if prefer:
        headers["Prefer"] = prefer
    request = Request(f"{SUPABASE_URL}/rest/v1/{path}", data=data, headers=headers, method=method)
    # A lost response to an RPC or write may hide a successful state change.
    # Only idempotent GETs are retried; never replay a claim or a status write here.
    retries = len(READ_RETRY_DELAYS) if method.upper() == "GET" else 0
    for attempt in range(retries + 1):
        try:
            with urlopen(request, timeout=30) as response:
                payload = response.read()
                return json.loads(payload.decode("utf-8")) if payload else None
        except HTTPError as exc:
            detail = exc.read(1500).decode("utf-8", "replace")
            message = describe_http_error(exc.code, detail)
            if exc.code in RETRYABLE_HTTP_CODES and attempt < retries:
                delay = max(READ_RETRY_DELAYS[attempt], retry_after_seconds(exc.headers, detail))
                if delay <= MAX_RETRY_WAIT_SECONDS:
                    print(f"Supabase-Lesezugriff vorübergehend fehlgeschlagen (HTTP {exc.code}); erneuter Versuch in {delay:g} Sekunden.", file=sys.stderr)
                    time.sleep(delay)
                    continue
            raise SupabaseAPIError(message) from exc
        except (URLError, TimeoutError, ConnectionError) as exc:
            if attempt < retries:
                delay = READ_RETRY_DELAYS[attempt]
                print(f"Supabase-Lesezugriff nicht erreichbar; erneuter Versuch in {delay} Sekunden.", file=sys.stderr)
                time.sleep(delay)
                continue
            raise SupabaseAPIError("Supabase API: Verbindung fehlgeschlagen oder Zeitüberschreitung.") from exc


def download_asset(path, event_id):
    if not isinstance(path, str) or not path.startswith(f"{event_id}/") or ".." in path.split("/"):
        raise RuntimeError("Ungültiger Anhangspfad")
    encoded = quote(path, safe="/")
    request = Request(
        f"{SUPABASE_URL}/storage/v1/object/annual-event-files/{encoded}",
        headers=api_headers(),
    )
    try:
        with urlopen(request, timeout=40) as response:
            data = response.read(MAX_BYTES + 1)
    except (HTTPError, URLError) as exc:
        raise RuntimeError(f"Anhang konnte nicht geladen werden: {path}") from exc
    if len(data) > MAX_BYTES:
        raise RuntimeError("Ein Anhang überschreitet 5 MB")
    return data


def download_library_asset(path, document_id):
    if not isinstance(path, str) or not path.startswith(f"{document_id}/") or ".." in path.split("/"):
        raise RuntimeError("Ungültiger Dokumentenpfad in der Ablage")
    encoded = quote(path, safe="/")
    request = Request(
        f"{SUPABASE_URL}/storage/v1/object/event-documents/{encoded}",
        headers=api_headers(),
    )
    try:
        with urlopen(request, timeout=40) as response:
            data = response.read(MAX_BYTES + 1)
    except (HTTPError, URLError) as exc:
        raise RuntimeError(f"Dokument konnte nicht geladen werden: {path}") from exc
    if len(data) > MAX_BYTES:
        raise RuntimeError("Ein Dokument überschreitet 5 MB")
    return data


def load_event_documents(event):
    ids = [value for value in (event.get("document_ids") or []) if re.fullmatch(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89ab][0-9a-fA-F]{3}-[0-9a-fA-F]{12}", str(value))]
    if not ids:
        return []
    filter_ids = ",".join(ids)
    documents = api("GET", f"event_documents?select=id,file_name,storage_path,mime_type,file_size&id=in.({filter_ids})") or []
    if len(documents) != len(set(ids)):
        raise RuntimeError("Mindestens ein ausgewähltes Dokument fehlt in der Ablage.")
    return documents


class SafeHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.stack = []
        self.suppress = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "iframe", "object"}:
            self.suppress += 1
            return
        if self.suppress or tag not in ALLOWED_TAGS:
            return
        attrs = dict(attrs)
        if tag == "a":
            href = attrs.get("href", "")
            if href.lower().startswith(("https://", "http://", "mailto:")):
                self.parts.append(f'<a href="{html.escape(href, quote=True)}" rel="noopener noreferrer">')
            else:
                self.parts.append("<a>")
        elif tag == "img":
            src = attrs.get("src", "")
            alt = attrs.get("alt", "")
            cid = src[4:] if src.lower().startswith("cid:") else ""
            if re.fullmatch(r"[A-Za-z0-9._-]{1,100}", cid):
                self.parts.append(f'<img src="cid:{html.escape(cid, quote=True)}" alt="{html.escape(alt, quote=True)}">')
        elif tag == "br":
            self.parts.append("<br>")
        else:
            self.parts.append(f"<{tag}>")
            self.stack.append(tag)

    def handle_endtag(self, tag):
        if tag in {"script", "style", "iframe", "object"} and self.suppress:
            self.suppress -= 1
            return
        if self.suppress:
            return
        if tag in self.stack:
            # Close any nested tags in order to keep valid, safe markup.
            while self.stack:
                opened = self.stack.pop()
                self.parts.append(f"</{opened}>")
                if opened == tag:
                    break

    def handle_data(self, data):
        if not self.suppress:
            self.parts.append(html.escape(data))

    def result(self):
        while self.stack:
            self.parts.append(f"</{self.stack.pop()}>")
        return "".join(self.parts)


def sanitize_html(source):
    parser = SafeHTML()
    parser.feed(source or "")
    parser.close()
    return parser.result()


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)


def plain_text(source):
    parser = PlainText()
    parser.feed(source or "")
    parser.close()
    text = " ".join(" ".join(parser.parts).split())
    return text or "Diese Nachricht enthält eine formatierte E-Mail."


def parse_mime(content_type):
    main, _, sub = (content_type or "application/octet-stream").partition("/")
    if main not in {"application", "audio", "image", "text", "video"}:
        return "application", "octet-stream"
    return main, sub.split(";", 1)[0] or "octet-stream"


def build_message(event, recipient, documents=None, signature_html=None):
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", recipient or ""):
        raise RuntimeError("Ungültige Empfängeradresse")
    subject = event.get("subject", "")
    if not subject.strip() or "\r" in subject or "\n" in subject:
        raise RuntimeError("Ungültige Betreffzeile")
    assets = event.get("assets") or []
    documents = documents or []
    total = sum(int(asset.get("size") or 0) for asset in assets) + sum(int(document.get("file_size") or 0) for document in documents)
    if total > MAX_BYTES:
        raise RuntimeError("Die Gesamtgröße der Anhänge überschreitet 5 MB")
    body_html = sanitize_html(event.get("body_html", ""))
    if event.get("append_signature") is True:
        signature_html = sanitize_html(signature_html or DEFAULT_SIGNATURE_HTML)
        if signature_html:
            body_html += signature_html
    sender_name = (event.get("sender_display_name") or FROM_NAME).strip()[:100]
    reply_to = (event.get("reply_to_email") or FROM_EMAIL).strip()
    if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", reply_to):
        raise RuntimeError("Ungültige Antwortadresse im Mailprofil")
    message = EmailMessage(policy=email.policy.SMTP)
    message["From"] = formataddr((sender_name, FROM_EMAIL))
    message["Reply-To"] = formataddr((sender_name, reply_to))
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(plain_text(body_html))
    message.add_alternative(body_html, subtype="html")
    html_part = message.get_body(preferencelist=("html",))
    actual_total = 0
    for asset in assets:
        content = download_asset(asset.get("path"), event["id"])
        actual_total += len(content)
        if actual_total > MAX_BYTES:
            raise RuntimeError("Die tatsächliche Gesamtgröße der Anhänge überschreitet 5 MB")
        maintype, subtype = parse_mime(asset.get("content_type"))
        filename = os.path.basename(asset.get("filename") or "Anhang")
        if asset.get("inline") and asset.get("cid"):
            if not re.fullmatch(r"[A-Za-z0-9._-]{1,100}", asset["cid"]):
                raise RuntimeError("Ungültige Bildkennung im eingebetteten Bild")
            html_part.add_related(content, maintype=maintype, subtype=subtype,
                                  cid=f"<{asset['cid']}>", filename=filename, disposition="inline")
        else:
            message.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename)
    for document in documents:
        content = download_library_asset(document.get("storage_path"), document.get("id"))
        actual_total += len(content)
        if actual_total > MAX_BYTES:
            raise RuntimeError("Die tatsächliche Gesamtgröße der Anhänge überschreitet 5 MB")
        maintype, subtype = parse_mime(document.get("mime_type"))
        filename = os.path.basename(document.get("file_name") or "Dokument")
        message.add_attachment(content, maintype=maintype, subtype=subtype, filename=filename)
    return message


def format_pre_event_date_range(event, event_date):
    start = event_date
    end = start
    try:
        if (event.get("recurrence") or "annual") == "once":
            end = dt.date.fromisoformat(str(event.get("event_end_date") or start.isoformat())[:10])
        else:
            end_month = int(event.get("event_end_month") or event.get("event_month") or start.month)
            end_day = int(event.get("event_end_day") or event.get("event_day") or start.day)
            end = dt.date(start.year, end_month, end_day)
            if end < start:
                end = dt.date(start.year + 1, end_month, end_day)
    except (TypeError, ValueError):
        end = start
    start_text = start.strftime("%d.%m.%Y")
    end_text = end.strftime("%d.%m.%Y")
    return start_text if end == start else f"{start_text}\u2013{end_text}"


def build_pre_event_reminder_message(event, event_date, recipient, documents=None, signature_html=None):
    title = str(event.get("title") or "Ereignis").strip() or "Ereignis"
    date_range = format_pre_event_date_range(event, event_date)
    body_html = (
        "<p>Guten Tag,</p>"
        "<p>hiermit erinnern wir Sie an das bevorstehende Ereignis.</p>"
        f"<p><strong>Ereignis:</strong> {html.escape(title)}<br>"
        f"<strong>Datum:</strong> {html.escape(date_range)}</p>"
    )
    reminder_event = dict(event)
    reminder_event["subject"] = f"Erinnerung: {title}"
    reminder_event["body_html"] = body_html
    reminder_event["append_signature"] = True
    return build_message(reminder_event, recipient, documents, signature_html or DEFAULT_SIGNATURE_HTML)


def upsert_delivery(event, event_date, recipient, status, sent_at=None, error=None, delivery_kind="reminder"):
    row = {
        "event_id": event["id"],
        "event_title": event.get("title"),
        "recurrence": event.get("recurrence") or "annual",
        "event_date": event_date.isoformat(),
        "occurrence_year": event_date.year,
        "recipient": recipient,
        "delivery_kind": delivery_kind,
        "status": status,
        "sent_at": sent_at,
        "error": (error or "")[:1000] or None,
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    api("POST", "annual_email_deliveries?on_conflict=event_id,occurrence_year,recipient,delivery_kind", [row],
        "resolution=merge-duplicates,return=minimal")


def smtp_connect():
    smtp = smtplib.SMTP_SSL("smtp.strato.de", 465, timeout=35, context=ssl.create_default_context())
    smtp.login(SMTP_USER, SMTP_PASSWORD)
    return smtp


class SMTPRecipientRejected(RuntimeError):
    """The server explicitly refused the sole recipient."""


def send_checked(smtp, message, recipient):
    refused = smtp.send_message(message)
    if recipient in refused:
        code, reason = refused[recipient]
        if isinstance(reason, bytes):
            reason = reason.decode("utf-8", "replace")
        raise SMTPRecipientRejected(f"SMTP hat die Empfängeradresse abgelehnt ({code}): {reason}")
    return refused


def smtp_explicitly_rejected(error):
    # Server replies explicitly rejecting DATA/sender/recipient are safe to classify
    # as unsent. Disconnects, timeouts, and unknown exceptions are ambiguous.
    return isinstance(error, (SMTPRecipientRejected, smtplib.SMTPRecipientsRefused, smtplib.SMTPResponseException))


def build_admin_failure_message(failures):
    message = EmailMessage(policy=email.policy.SMTP)
    message["From"] = formataddr((FROM_NAME, FROM_EMAIL))
    message["To"] = ADMIN_ALERT_EMAIL
    message["Subject"] = "Fehler beim automatischen Mailversand im Vereinskalender"
    lines = [
        "Beim automatischen Versand von Ereignis- oder Erinnerungsmails ist ein Fehler aufgetreten.",
        f"Zeitpunkt: {dt.datetime.now(TZ).strftime('%d.%m.%Y %H:%M:%S %Z')}",
        "",
    ]
    for number, failure in enumerate(failures, 1):
        event = failure.get("event") or {}
        event_date = failure.get("event_date")
        if isinstance(event_date, (dt.date, dt.datetime)):
            event_date = event_date.strftime("%d.%m.%Y")
        if failure.get("workflow"):
            lines.append(f"{number}. Workflow: {failure['workflow']}")
        elif event:
            kind = "Jährliche Erinnerung" if failure.get("send_on_date") else "Ereignis-Erinnerung"
            lines.append(f"{number}. {kind}: {event.get('title') or 'Titel nicht verfügbar'}")
        else:
            lines.append(f"{number}. Allgemeiner Workflow-Fehler")
        if event_date:
            lines.append(f"Datum: {event_date}")
        if failure.get("recipient"):
            lines.append(f"Empfänger: {failure['recipient']}")
        if failure.get("test_request_id"):
            lines.append(f"Testmail-Auftrag: {failure['test_request_id']}")
        lines.extend([f"Fehler: {failure.get('error') or 'Unbekannter Fehler'}", ""])
    message.set_content("\n".join(lines))
    return message


def notify_admin_failure(failures, smtp=None):
    failures = [failure for failure in failures if failure.get("notify_admin", True)]
    if not failures:
        return True
    message = build_admin_failure_message(failures)
    last_error = None
    for attempt in range(2):
        connection = smtp if attempt == 0 and smtp is not None else None
        owned_connection = False
        if connection is None:
            try:
                connection = smtp_connect()
                owned_connection = True
            except Exception as exc:
                last_error = exc
                continue
        try:
            send_checked(connection, message, ADMIN_ALERT_EMAIL)
            print(f"Fehlerhinweis an {ADMIN_ALERT_EMAIL} versendet.")
            for failure in failures:
                if failure.get("test_request_id"):
                    mark_test_admin_notified(failure["test_request_id"])
                else:
                    mark_delivery_admin_notified(failure)
            return True
        except Exception as exc:
            # After an SMTP attempt, an exception can mean the alert was accepted.
            # Do not blindly replay this message on another connection.
            last_error = exc
            break
        finally:
            if owned_connection:
                try:
                    connection.quit()
                except Exception:
                    pass
    print(f"Admin-Fehlerhinweis konnte nicht versendet werden: {last_error}", file=sys.stderr)
    return False


def update_test_request(request_id, status, error=None, event=None):
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    row = {
        "status": status,
        "processed_at": now if status in {"sent", "failed"} else None,
        "updated_at": now,
        "error": (error or "")[:1000] or None,
    }
    if event:
        row.update({
            "event_title": event.get("title"),
            "recurrence": event.get("recurrence") or "annual",
            "event_date": event.get("event_date"),
            "event_month": event.get("event_month"),
            "event_day": event.get("event_day"),
        })
    api("PATCH", f"annual_email_test_requests?id=eq.{request_id}", row, "return=minimal")


def claim_test_request():
    rows = api("POST", "rpc/claim_annual_email_test_request", {}) or []
    return rows[0] if rows else None


def process_test_requests():
    alert_stale_test_requests()
    pending = api("GET", "annual_email_test_requests?select=id&status=eq.pending&limit=1") or []
    if not pending:
        print("Keine Testmail-Anfragen in der Warteschlange.")
        return
    try:
        smtp = smtp_connect()
    except Exception as exc:
        error = f"SMTP-Verbindung fehlgeschlagen: {exc}"
        while True:
            request = claim_test_request()
            if not request:
                break
            update_test_request(request["id"], "failed", error)
            print(f"Testmail fehlgeschlagen für {request.get('recipient')}: {error}", file=sys.stderr)
        return
    try:
        while True:
            request = claim_test_request()
            if not request:
                break
            request_id = request["id"]
            event = None
            try:
                events = api(
                    "GET",
                    "annual_email_events?select=id,title,recurrence,event_date,event_end_date,event_month,event_day,event_end_month,event_end_day,subject,body_html,assets,document_ids,sender_display_name,reply_to_email,sender_profile_id,append_signature"
                    f"&id=eq.{request['event_id']}&limit=1",
                ) or []
                if not events:
                    raise RuntimeError("Das zugehörige Ereignis wurde nicht gefunden.")
                event = dict(events[0])
                update_test_request(request_id, "sending", event=event)
                event["subject"] = "[TEST] " + event["subject"]
                event["body_html"] = (
                    '<p><strong>Dies ist eine Testmail. Es wurde noch keine reguläre Ereignis-E-Mail versendet.</strong></p>'
                    + event.get("body_html", "")
                )
                documents = load_event_documents(event)
                signature_html = event_signature_html() if event.get("append_signature") is True else None
                message = build_message(event, request["recipient"], documents, signature_html)
            except Exception as exc:
                # No SMTP attempt has been made in this block.
                update_test_request(request_id, "failed", str(exc)[:1000], event=event)
                print(f"Testmail-Vorbereitung fehlgeschlagen: {exc}", file=sys.stderr)
                continue
            try:
                send_checked(smtp, message, request["recipient"])
            except Exception as exc:
                if smtp_explicitly_rejected(exc):
                    update_test_request(request_id, "failed", str(exc)[:1000], event=event)
                    print(f"Testmail ausdrücklich abgelehnt: {exc}", file=sys.stderr)
                else:
                    error = f"SMTP-Versandstatus unklar: {exc}. Nicht automatisch erneut senden; manuell prüfen."
                    notify_admin_failure([{"workflow": "Testmails für jährliche Ereignisse", "test_request_id": request_id,
                                           "recipient": request.get("recipient"), "error": error}])
                    print(error, file=sys.stderr)
                    break  # Leave other pending requests unclaimed.
                continue
            try:
                update_test_request(request_id, "sent", event=event)
                print(f"Testmail vom SMTP-Server angenommen: {request['recipient']}")
            except Exception as exc:
                # A failed response may still mean the write succeeded. Never mark failed.
                error = f"SMTP hat die Testmail angenommen; der Status konnte nicht sicher gespeichert werden: {exc}. Nicht erneut senden; manuell prüfen."
                notify_admin_failure([{"workflow": "Testmails für jährliche Ereignisse", "test_request_id": request_id,
                                       "recipient": request.get("recipient"), "error": error}])
                print(error, file=sys.stderr)
                break  # Preserve other requests for a later run.
    finally:
        try:
            smtp.quit()
        except Exception:
            pass


def event_signature_html():
    rows = api("GET", "site_configuration?select=event_signature_html&singleton=eq.true&limit=1") or []
    configured = rows[0].get("event_signature_html") if rows else None
    return sanitize_html(configured or DEFAULT_SIGNATURE_HTML)


def previous_delivery_statuses(event_id, year, delivery_kind="reminder"):
    return api(
        "GET",
        "annual_email_deliveries?select=recipient,status,updated_at,delivery_kind,last_notified_at,error"
        f"&event_id=eq.{event_id}&occurrence_year=eq.{year}&delivery_kind=eq.{delivery_kind}",
    ) or []


def delivery_is_stale(row, now=None):
    """Return whether a sending lease has expired and can be recovered."""
    raw_updated_at = row.get("updated_at")
    try:
        updated_at = dt.datetime.fromisoformat(str(raw_updated_at).replace("Z", "+00:00"))
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=dt.timezone.utc)
    except (TypeError, ValueError):
        # Legacy/incomplete sending rows have no reliable lease timestamp.
        return True
    now = now or dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)
    else:
        now = now.astimezone(dt.timezone.utc)
    return now - updated_at.astimezone(dt.timezone.utc) >= STALE_SENDING_AFTER


def admin_alert_due(previous, recipient, now=None):
    """Throttle repeated notices while allowing periodic reminders about outages."""
    recipient_key = str(recipient).casefold()
    row = next((item for item in previous
                if str(item.get("recipient", "")).casefold() == recipient_key
                and item.get("status") in {"failed", "sending"}), None)
    if row is None or not row.get("last_notified_at"):
        return True
    try:
        notified_at = dt.datetime.fromisoformat(str(row["last_notified_at"]).replace("Z", "+00:00"))
        if notified_at.tzinfo is None:
            notified_at = notified_at.replace(tzinfo=dt.timezone.utc)
    except (TypeError, ValueError):
        return True
    now = now or dt.datetime.now(dt.timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=dt.timezone.utc)
    else:
        now = now.astimezone(dt.timezone.utc)
    return now - notified_at.astimezone(dt.timezone.utc) >= ADMIN_ALERT_COOLDOWN


def mark_delivery_admin_notified(failure):
    event = failure.get("event") or {}
    recipient = failure.get("recipient")
    event_date = failure.get("event_date")
    occurrence_year = failure.get("occurrence_year") or (event_date.year if isinstance(event_date, (dt.date, dt.datetime)) else None)
    if not event.get("id") or not recipient or not occurrence_year:
        return
    delivery_kind = failure.get("delivery_kind") or (
        "on_date" if failure.get("send_on_date") else "reminder"
    )
    path = (
        "annual_email_deliveries?"
        f"event_id=eq.{event['id']}&occurrence_year=eq.{occurrence_year}"
        f"&recipient=eq.{quote(str(recipient), safe='')}&delivery_kind=eq.{delivery_kind}"
    )
    try:
        api("PATCH", path, {"last_notified_at": dt.datetime.now(dt.timezone.utc).isoformat()},
            "return=minimal")
    except Exception as exc:
        print(f"Admin-Hinweiszeitpunkt konnte nicht gespeichert werden: {exc}", file=sys.stderr)


def handled_delivery_recipients(event, event_date, previous, delivery_kind="reminder", now=None):
    """An interrupted 'sending' attempt is ambiguous even after its lease expires."""
    handled = set()
    for row in previous:
        recipient = row.get("recipient")
        if recipient and row.get("status") in {"sent", "sending"}:
            handled.add(str(recipient).casefold())
    return handled


def mark_test_admin_notified(request_id):
    try:
        api("PATCH", f"annual_email_test_requests?id=eq.{quote(str(request_id), safe='')}&status=eq.sending",
            {"error": TEST_ALERT_MARKER, "updated_at": dt.datetime.now(dt.timezone.utc).isoformat()},
            "return=minimal")
    except Exception as exc:
        print(f"Testmail-Hinweiszeitpunkt konnte nicht gespeichert werden: {exc}", file=sys.stderr)


def paged_get(path, page_size=100):
    """Read all pages so already-notified rows cannot hide later stuck rows."""
    rows = []
    offset = 0
    while True:
        page = api("GET", f"{path}&order=id.asc&limit={page_size}&offset={offset}") or []
        rows.extend(page)
        if len(page) < page_size:
            return rows
        offset += len(page)


def alert_stale_test_requests():
    cutoff = (dt.datetime.now(dt.timezone.utc) - STALE_SENDING_AFTER).isoformat()
    rows = paged_get("annual_email_test_requests?select=id,recipient,updated_at,error"
                     f"&status=eq.sending&updated_at=lt.{quote(cutoff, safe='')}")
    failures = []
    now = dt.datetime.now(dt.timezone.utc)
    for row in rows:
        if row.get("error") == TEST_ALERT_MARKER:
            try:
                updated = dt.datetime.fromisoformat(str(row.get("updated_at")).replace("Z", "+00:00"))
                if updated.tzinfo is None:
                    updated = updated.replace(tzinfo=dt.timezone.utc)
                if now - updated.astimezone(dt.timezone.utc) < ADMIN_ALERT_COOLDOWN:
                    continue
            except (ValueError, TypeError):
                pass
        failures.append({"workflow": "Testmails für jährliche Ereignisse", "test_request_id": row.get("id"),
                         "recipient": row.get("recipient"), "error": "Versandstatus seit mindestens 15 Minuten unklar. Nicht automatisch erneut senden; manuell prüfen."})
    if failures:
        notify_admin_failure(failures)


def alert_stale_deliveries():
    cutoff = (dt.datetime.now(dt.timezone.utc) - STALE_SENDING_AFTER).isoformat()
    rows = paged_get("annual_email_deliveries?select=id,event_id,event_title,event_date,occurrence_year,recipient,delivery_kind,status,updated_at,last_notified_at"
                     f"&status=eq.sending&updated_at=lt.{quote(cutoff, safe='')}")
    failures = []
    for row in rows:
        recipient = row.get("recipient")
        if not recipient or not admin_alert_due([row], recipient):
            continue
        try:
            event_date = dt.date.fromisoformat(str(row.get("event_date"))[:10])
        except (ValueError, TypeError):
            event_date = None
        failures.append({"event": {"id": row.get("event_id"), "title": row.get("event_title")},
                         "event_date": event_date, "occurrence_year": row.get("occurrence_year"),
                         "recipient": recipient, "delivery_kind": row.get("delivery_kind"),
                         "send_on_date": row.get("delivery_kind") == "on_date",
                         "error": "Versandstatus seit mindestens 15 Minuten unklar. Nicht automatisch erneut senden; manuell prüfen."})
    if failures:
        notify_admin_failure(failures)


def event_occurs_on(event, date):
    recurrence = event.get("recurrence") or "annual"
    if recurrence == "once":
        return event.get("event_date") == date.isoformat()
    if recurrence == "annual":
        try:
            return int(event.get("event_month")) == date.month and int(event.get("event_day")) == date.day
        except (TypeError, ValueError):
            return False
    return False


def reminder_days(event):
    try:
        days = int(event.get("reminder_days"))
    except (TypeError, ValueError):
        return None
    return days if days in {1, 2, 7} else None


def event_reminder_due_on(event, today):
    if event.get("active") is not True or event.get("reminder_enabled") is not True:
        return False
    days = reminder_days(event)
    return days is not None and event_occurs_on(event, today + dt.timedelta(days=days))


def event_email_on_date_due_on(event, today):
    return (event.get("active") is True
            and event.get("email_on_date") is True
            and event.get("recurrence") == "annual"
            and event_occurs_on(event, today))


def send_event_recipients(event, event_date, smtp, send_on_date=False):
    enabled = event.get("active") is True and (
        event.get("email_on_date") is True if send_on_date else event.get("reminder_enabled") is True
    )
    if not enabled:
        print(f"Erinnerung fuer Ereignis {event.get('id')} deaktiviert; kein Versand.")
        return []
    delivery_kind = "on_date" if send_on_date else "reminder"
    previous = previous_delivery_statuses(event["id"], event_date.year, delivery_kind)
    handled = handled_delivery_recipients(event, event_date, previous, delivery_kind=delivery_kind)
    recipients = event.get("recipients") or []
    if not recipients:
        return [{"event": event, "event_date": event_date, "recipient": None,
                 "send_on_date": send_on_date, "error": "Keine Empfaenger hinterlegt."}]
    documents = None
    documents_loaded = False
    documents_error = None
    signature_html = event_signature_html() if (not send_on_date or event.get("append_signature") is True) else None
    failures = []

    for recipient in recipients:
        if recipient.lower() in handled:
            print(f"Bereits versendet oder in Bearbeitung: Ereignis {event['id']} an {recipient}")
            continue
        handled.add(recipient.lower())
        try:
            upsert_delivery(event, event_date, recipient, "sending", delivery_kind=delivery_kind)
            if not documents_loaded:
                try:
                    documents = load_event_documents(event)
                except Exception as exc:
                    documents_error = str(exc)
                documents_loaded = True
            if documents_error:
                raise RuntimeError(documents_error)
            if send_on_date:
                message = build_message(event, recipient, documents, signature_html)
            else:
                message = build_pre_event_reminder_message(event, event_date, recipient, documents, signature_html)
        except Exception as exc:
            try:
                upsert_delivery(event, event_date, recipient, "failed", error=str(exc), delivery_kind=delivery_kind)
            except Exception as log_error:
                print(f"Versandfehler konnte nicht protokolliert werden: {log_error}", file=sys.stderr)
            failures.append({"event": event, "event_date": event_date, "recipient": recipient,
                             "send_on_date": send_on_date, "delivery_kind": delivery_kind,
                             "notify_admin": admin_alert_due(previous, recipient), "error": str(exc)})
            print(f"FEHLER fuer Ereignis {event['id']} / {recipient}: {exc}", file=sys.stderr)
            continue

        try:
            send_checked(smtp, message, recipient)
        except Exception as exc:
            if smtp_explicitly_rejected(exc):
                try:
                    upsert_delivery(event, event_date, recipient, "failed", error=str(exc), delivery_kind=delivery_kind)
                except Exception as log_error:
                    print(f"Versandfehler konnte nicht protokolliert werden: {log_error}", file=sys.stderr)
                error = str(exc)
            else:
                error = f"SMTP-Versandstatus unklar: {exc}. Nicht automatisch erneut senden; manuell prüfen."
            failures.append({"event": event, "event_date": event_date, "recipient": recipient,
                             "send_on_date": send_on_date, "delivery_kind": delivery_kind,
                             "notify_admin": admin_alert_due(previous, recipient), "error": error,
                             "stop_batch": not smtp_explicitly_rejected(exc)})
            print(f"FEHLER fuer Ereignis {event['id']} / {recipient}: {error}", file=sys.stderr)
            if not smtp_explicitly_rejected(exc):
                break  # Do not claim more recipients on an uncertain SMTP connection.
            continue

        sent_at = dt.datetime.now(dt.timezone.utc).isoformat()
        try:
            upsert_delivery(event, event_date, recipient, "sent", sent_at, delivery_kind=delivery_kind)
            print(f"Versendet: Ereignis {event['id']} an {recipient}")
        except Exception as exc:
            error = f"SMTP hat die Mail angenommen, aber der Erfolgsstatus konnte nicht gespeichert werden: {exc}"
            failures.append({"event": event, "event_date": event_date, "recipient": recipient,
                             "send_on_date": send_on_date, "delivery_kind": delivery_kind,
                             "notify_admin": admin_alert_due(previous, recipient), "error": error,
                             "stop_batch": True})
            print(f"FEHLER beim Protokollieren des Versands fuer Ereignis {event['id']} / {recipient}: {exc}", file=sys.stderr)
            break
    return failures


def main():
    if "--tests-only" in sys.argv:
        process_test_requests()
        return
    alert_stale_deliveries()
    now = dt.datetime.now(TZ)
    print(f"Pruefe faellige Ereignis-E-Mails fuer {now.date()} (Europe/Berlin).")
    query = (
        "annual_email_events?select=id,title,recurrence,event_date,event_end_date,event_month,event_day,event_end_month,event_end_day,recipients,subject,body_html,assets,document_ids,sender_display_name,reply_to_email,sender_profile_id,active,email_on_date,reminder_enabled,reminder_days,append_signature"
        "&active=eq.true"
    )
    candidates = api("GET", query) or []
    due_events = []
    for event in candidates:
        if event_email_on_date_due_on(event, now.date()):
            due_events.append((event, now.date(), True))
        if event_reminder_due_on(event, now.date()):
            event_date = now.date() + dt.timedelta(days=reminder_days(event))
            due_events.append((event, event_date, False))
    if not due_events:
        print(f"Keine aktivierten Ereignis-Erinnerungen am Faelligkeitstag {now.strftime('%d.%m.%Y')}.")
        return

    try:
        smtp = smtp_connect()
    except Exception as exc:
        error = f"SMTP-Verbindung fehlgeschlagen: {exc}"
        failures = []
        for event, event_date, send_on_date in due_events:
            try:
                delivery_kind = "on_date" if send_on_date else "reminder"
                previous = previous_delivery_statuses(event["id"], event_date.year, delivery_kind)
                handled = handled_delivery_recipients(event, event_date, previous, delivery_kind=delivery_kind)
                recipients = event.get("recipients") or []
                if not recipients:
                    failures.append({"event": event, "event_date": event_date, "recipient": None,
                                     "send_on_date": send_on_date, "error": error})
                for recipient in recipients:
                    if recipient.lower() not in handled:
                        try:
                            upsert_delivery(event, event_date, recipient, "failed", error=error, delivery_kind=delivery_kind)
                        except Exception as log_error:
                            print(f"Fehler konnte nicht protokolliert werden: {log_error}", file=sys.stderr)
                        failures.append({"event": event, "event_date": event_date, "recipient": recipient,
                                         "send_on_date": send_on_date, "delivery_kind": delivery_kind,
                                         "notify_admin": admin_alert_due(previous, recipient), "error": error})
            except Exception as log_error:
                print(f"Fehler konnte nicht protokolliert werden: {log_error}", file=sys.stderr)
                failures.append({"event": event, "event_date": event_date, "recipient": None,
                                 "send_on_date": send_on_date, "error": f"{error}; Protokollfehler: {log_error}"})
        print(error, file=sys.stderr)
        notify_admin_failure(failures)
        return

    failures = []
    try:
        for event, event_date, send_on_date in due_events:
            try:
                event_failures = send_event_recipients(event, event_date, smtp, send_on_date=send_on_date)
                failures.extend(event_failures)
                if any(failure.get("stop_batch") for failure in event_failures):
                    break
            except Exception as exc:
                print(f"FEHLER fuer Ereignis {event.get('id')}: {exc}", file=sys.stderr)
                failures.append({"event": event, "event_date": event_date, "recipient": None,
                                 "send_on_date": send_on_date, "error": str(exc)})
        if failures:
            # A fresh connection is important after an uncertain SMTP failure.
            notify_admin_failure(failures)
    finally:
        try:
            smtp.quit()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Versandlauf fehlgeschlagen: {error}", file=sys.stderr)
        try:
            workflow = "Testmails für jährliche Ereignisse" if "--tests-only" in sys.argv else "Jährliche Ereignis-E-Mails"
            notify_admin_failure([{"workflow": workflow, "error": f"Unerwarteter Workflow-Fehler: {error}"}])
        except Exception as notify_error:
            print(f"Admin-Fehlerhinweis fehlgeschlagen: {notify_error}", file=sys.stderr)
        sys.exit(1)
