#!/usr/bin/env python3
"""Send authenticated users' one-off messages from the private mail composer outbox."""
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
from email.utils import formataddr
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

FROM_EMAIL = "vfb-app@vfb-groetzingen.de"
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_ATTACHMENTS = 5
MAX_RECIPIENTS = 50
MAX_BATCH_SIZE = 500
SEND_INTERVAL_SECONDS = 20
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89ab][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
EMAIL_RE = re.compile(r"^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$")
ALLOWED_MIME = {"application/pdf", "image/jpeg", "image/png", "image/webp"}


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
    headers = {"apikey": SERVICE_KEY, "Accept": "application/json"}
    if not SERVICE_KEY.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {SERVICE_KEY}"
    return headers


def api(method, path, body=None, prefer=None):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = api_headers()
    if data is not None:
        headers["Content-Type"] = "application/json"
    if prefer:
        headers["Prefer"] = prefer
    request = Request(f"{SUPABASE_URL}/rest/v1/{path}", data=data, headers=headers, method=method)
    try:
        with urlopen(request, timeout=30) as response:
            payload = response.read()
            return json.loads(payload.decode("utf-8")) if payload else None
    except (HTTPError, URLError) as exc:
        detail = exc.read(1500).decode("utf-8", "replace") if isinstance(exc, HTTPError) else str(exc)
        raise RuntimeError(f"Supabase API fehlgeschlagen: {detail}") from exc


def storage_download(bucket, path, expected_size):
    if not isinstance(path, str) or ".." in path.split("/") or path.startswith("/"):
        raise RuntimeError("Ungültiger Speicherpfad für einen Mailanhang.")
    request = Request(
        f"{SUPABASE_URL}/storage/v1/object/{bucket}/{quote(path, safe='/')}",
        headers=api_headers(),
    )
    try:
        with urlopen(request, timeout=40) as response:
            content = response.read(MAX_ATTACHMENT_BYTES + 1)
    except (HTTPError, URLError) as exc:
        raise RuntimeError("Ein ausgewählter Mailanhang konnte nicht geladen werden.") from exc
    if not content or len(content) > MAX_ATTACHMENT_BYTES or len(content) != expected_size:
        raise RuntimeError("Die gespeicherte Anhangsgröße stimmt nicht mit der Datei überein.")
    return content


def validate_attachment_metadata(item, kind):
    identifier = str(item.get("id") or "")
    path = item.get("storage_path")
    file_name = os.path.basename(str(item.get("file_name") or ""))
    mime_type = str(item.get("mime_type") or "").lower()
    size = int(item.get("file_size") or 0)
    if not UUID_RE.fullmatch(identifier):
        raise RuntimeError("Ungültige Anhangs-ID.")
    if not file_name or len(file_name) > 200 or any(char in file_name for char in "\r\n\x00"):
        raise RuntimeError("Ungültiger Dateiname für einen Mailanhang.")
    if mime_type not in ALLOWED_MIME or size < 1 or size > MAX_ATTACHMENT_BYTES:
        raise RuntimeError("Nicht unterstützter Dateityp oder ungültige Dateigröße.")
    if kind == "document" and (not isinstance(path, str) or not path.startswith(f"{identifier}/")):
        raise RuntimeError("Ungültiger Pfad in der Dokumentenablage.")
    if kind == "upload":
        owner_id = str(item.get("created_by") or "")
        if not UUID_RE.fullmatch(owner_id) or not isinstance(path, str) or not path.startswith(f"{owner_id}/{identifier}/"):
            raise RuntimeError("Ungültiger Pfad für einen eigenen Mailanhang.")
    return {"filename": file_name, "mime_type": mime_type, "size": size, "path": path, "id": identifier, "kind": kind}


def load_attachments(item):
    document_ids = item.get("document_ids") or []
    upload_ids = item.get("upload_ids") or []
    campaign_id = str(item.get("campaign_id") or "")
    if campaign_id:
        if not UUID_RE.fullmatch(campaign_id):
            raise RuntimeError("Ungültige Serienbrief-ID.")
        campaign = api("GET", f"mail_composer_campaigns?select=upload_ids&id=eq.{quote(campaign_id, safe='-')}&limit=1") or []
        if len(campaign) != 1:
            raise RuntimeError("Serienbrief-Anhänge sind nicht mehr verfügbar.")
        upload_ids = campaign[0].get("upload_ids") or []
    if not isinstance(document_ids, list) or not isinstance(upload_ids, list):
        raise RuntimeError("Ungültige Anhangsauswahl in der Warteschlange.")
    all_ids = document_ids + upload_ids
    if len(all_ids) > MAX_ATTACHMENTS or any(not isinstance(value, str) or not UUID_RE.fullmatch(value) for value in all_ids):
        raise RuntimeError("Ungültige Anhangsauswahl in der Warteschlange.")
    if len(set(all_ids)) != len(all_ids):
        raise RuntimeError("Ein Anhang wurde mehrfach ausgewählt.")
    metadata = []
    if document_ids:
        filter_ids = ",".join(document_ids)
        docs = api("GET", f"event_documents?select=id,file_name,storage_path,mime_type,file_size&id=in.({filter_ids})") or []
        if len(docs) != len(document_ids) or {str(row.get("id")) for row in docs} != set(document_ids):
            raise RuntimeError("Ein ausgewähltes Dokument ist nicht mehr in der Ablage verfügbar.")
        metadata.extend(validate_attachment_metadata(doc, "document") for doc in docs)
    if upload_ids:
        filter_ids = ",".join(upload_ids)
        if campaign_id:
            uploads = api("GET", f"mail_composer_uploads?select=id,created_by,file_name,storage_path,mime_type,file_size,queued_campaign_id&id=in.({filter_ids})&queued_campaign_id=eq.{quote(campaign_id, safe='-')}") or []
        else:
            mail_id = quote(str(item.get("id") or ""), safe="-")
            uploads = api("GET", f"mail_composer_uploads?select=id,created_by,file_name,storage_path,mime_type,file_size,queued_mail_id&id=in.({filter_ids})&queued_mail_id=eq.{mail_id}") or []
        if len(uploads) != len(upload_ids) or {str(row.get("id")) for row in uploads} != set(upload_ids):
            raise RuntimeError("Ein eigener Dateianhang ist nicht mehr für diese Nachricht verfügbar.")
        metadata.extend(validate_attachment_metadata(upload, "upload") for upload in uploads)
    if sum(item["size"] for item in metadata) > MAX_ATTACHMENT_BYTES:
        raise RuntimeError("Die gemeinsame Größe aller Anhänge überschreitet 5 MB.")
    attachments = []
    for meta in metadata:
        bucket = "event-documents" if meta["kind"] == "document" else "mail-composer-files"
        content = storage_download(bucket, meta["path"], meta["size"])
        attachments.append({"filename": meta["filename"], "mime_type": meta["mime_type"], "content": content, "upload_id": meta["id"] if meta["kind"] == "upload" else None})
    if sum(len(attachment["content"]) for attachment in attachments) > MAX_ATTACHMENT_BYTES:
        raise RuntimeError("Die gemeinsame Größe aller Anhänge überschreitet 5 MB.")
    return attachments


RICH_MAIL_BODY_PREFIX = "<!--vfb-mail-html-v1-->"
RICH_MAIL_TAGS = {"p", "div", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "a", "img"}
RICH_MAIL_BLOCK_TAGS = {"p", "div", "ul", "ol"}
RICH_MAIL_VOID_TAGS = {"br", "img"}
RICH_MAIL_BLOCKED_TAGS = {"script", "style", "iframe", "object", "embed", "svg", "math", "template"}
INLINE_IMAGE_MIME = {"image/jpeg", "image/png", "image/webp"}


class RichMailHtmlSanitizer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.html_parts = []
        self.text_parts = []
        self.inline_ids = []
        self.open_tags = []
        self.skip_depth = 0

    def _plain_break(self, count=1):
        current = "".join(self.text_parts)
        if not current:
            return
        trailing = len(current) - len(current.rstrip("\n"))
        if trailing < count:
            self.text_parts.append("\n" * (count - trailing))

    @staticmethod
    def _safe_link(value):
        value = str(value or "").strip()
        if re.search(r"[\x00-\x20]", value):
            return ""
        parsed = urlsplit(value)
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            return value
        if parsed.scheme == "mailto" and parsed.path:
            return value
        return ""

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if self.skip_depth:
            if tag in RICH_MAIL_BLOCKED_TAGS:
                self.skip_depth += 1
            return
        if tag in RICH_MAIL_BLOCKED_TAGS:
            self.skip_depth = 1
            return
        if tag not in RICH_MAIL_TAGS:
            return
        attributes = dict(attrs)
        if tag in RICH_MAIL_BLOCK_TAGS:
            self._plain_break(2)
        elif tag == "li":
            self._plain_break(1)
            self.text_parts.append("• ")
        elif tag == "br":
            self.html_parts.append("<br>")
            self.text_parts.append("\n")
            return
        elif tag == "img":
            source = str(attributes.get("src") or "")
            match = re.fullmatch(r"cid:([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})", source, re.I)
            alt = str(attributes.get("alt") or "")[:200]
            if match:
                identifier = match.group(1).lower()
                self.html_parts.append(f'<img src="cid:{identifier}" alt="{html.escape(alt, quote=True)}">')
                if identifier not in self.inline_ids:
                    self.inline_ids.append(identifier)
                self.text_parts.append(alt or "[Bild]")
            elif alt:
                self.html_parts.append(html.escape(alt))
                self.text_parts.append(alt)
            return
        if tag == "a":
            href = self._safe_link(attributes.get("href"))
            self.html_parts.append(f'<a href="{html.escape(href, quote=True)}">' if href else "<a>")
        else:
            self.html_parts.append(f"<{tag}>")
        if tag not in RICH_MAIL_VOID_TAGS:
            self.open_tags.append(tag)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if self.skip_depth:
            if tag in RICH_MAIL_BLOCKED_TAGS:
                self.skip_depth = max(0, self.skip_depth - 1)
            return
        if tag not in RICH_MAIL_TAGS or tag in RICH_MAIL_VOID_TAGS or tag not in self.open_tags:
            return
        while self.open_tags:
            opened = self.open_tags.pop()
            self.html_parts.append(f"</{opened}>")
            if opened == tag:
                break
        if tag in {"p", "div", "li"}:
            self._plain_break(1)

    def handle_data(self, data):
        if self.skip_depth or not data:
            return
        self.html_parts.append(html.escape(data))
        self.text_parts.append(data)


def sanitize_rich_mail_body(source):
    parser = RichMailHtmlSanitizer()
    parser.feed(source or "")
    parser.close()
    while parser.open_tags:
        parser.html_parts.append(f"</{parser.open_tags.pop()}>")
    plain = "".join(parser.text_parts).replace("\xa0", " ")
    plain = re.sub(r"[ \t]*\n[ \t]*", "\n", plain)
    plain = re.sub(r"\n{3,}", "\n\n", plain).strip()
    return "".join(parser.html_parts), plain, parser.inline_ids


def text_to_html(source):
    paragraphs = [paragraph.strip() for paragraph in re.split(r"\n\s*\n", source or "") if paragraph.strip()]
    return "".join(f"<p>{'<br>'.join(html.escape(line) for line in paragraph.splitlines())}</p>" for paragraph in paragraphs)

def build_message(item, attachments=None):
    to_addresses = item.get("to_addresses") or []
    cc_addresses = item.get("cc_addresses") or []
    bcc_addresses = item.get("bcc_addresses") or []
    if item.get("campaign_id") and (len(to_addresses) != 1 or cc_addresses or bcc_addresses):
        raise RuntimeError("Eine Serienbrief-Mail muss genau eine einzelne Empfängeradresse haben.")
    all_recipients = to_addresses + cc_addresses + bcc_addresses
    if not isinstance(all_recipients, list) or not all_recipients or len(all_recipients) > MAX_RECIPIENTS:
        raise RuntimeError("Ungültige Empfängerauswahl.")
    if any(not isinstance(address, str) or not EMAIL_RE.fullmatch(address) for address in all_recipients):
        raise RuntimeError("Ungültige Empfängeradresse in der Warteschlange.")
    if len({address.casefold() for address in all_recipients}) != len(all_recipients):
        raise RuntimeError("Doppelte Empfängeradresse in der Warteschlange.")
    subject = str(item.get("subject") or "").strip()
    if not subject or len(subject) > 200 or "\r" in subject or "\n" in subject:
        raise RuntimeError("Ungültiger Betreff.")
    stored_body = str(item.get("body_text") or "").strip()
    if not stored_body or len(stored_body) > 20000:
        raise RuntimeError("Ungültiger Nachrichtentext.")
    is_rich = stored_body.startswith(RICH_MAIL_BODY_PREFIX)
    if is_rich:
        rich_fragment, body, inline_ids = sanitize_rich_mail_body(stored_body[len(RICH_MAIL_BODY_PREFIX):])
        html_body = f"<html><body>{rich_fragment}</body></html>"
        if not body and not inline_ids:
            raise RuntimeError("Ungültiger Nachrichtentext.")
    else:
        body = stored_body
        html_body = f"<html><body>{text_to_html(body)}</body></html>"
        inline_ids = []

    attachments = attachments or []
    if len(attachments) > MAX_ATTACHMENTS:
        raise RuntimeError("Höchstens fünf Dateien dürfen angehängt werden.")
    total_bytes = 0
    uploads_by_id = {}
    for attachment in attachments:
        mime_type = attachment.get("mime_type")
        filename = str(attachment.get("filename") or "")
        content = attachment.get("content")
        upload_id = str(attachment.get("upload_id") or "").lower()
        if mime_type not in ALLOWED_MIME or not filename or any(char in filename for char in "\r\n\x00") or not isinstance(content, bytes):
            raise RuntimeError("Ungültiger Mailanhang.")
        total_bytes += len(content)
        if total_bytes > MAX_ATTACHMENT_BYTES:
            raise RuntimeError("Die gemeinsame Größe aller Anhänge überschreitet 5 MB.")
        if upload_id:
            uploads_by_id[upload_id] = attachment
    for identifier in inline_ids:
        image = uploads_by_id.get(identifier)
        if not image or image.get("mime_type") not in INLINE_IMAGE_MIME:
            raise RuntimeError("Ein eingebettetes Bild ist nicht als eigener Bildanhang verfügbar.")

    display_name = str(item.get("sender_display_name") or "").strip()[:100]
    reply_to = str(item.get("reply_to_email") or "").strip()
    if not display_name or any(char in display_name for char in "\r\n") or not EMAIL_RE.fullmatch(reply_to):
        raise RuntimeError("Ungültiges Versand- oder Antwortprofil.")
    message = EmailMessage(policy=email.policy.SMTP)
    message["From"] = formataddr((display_name, FROM_EMAIL))
    message["Reply-To"] = reply_to
    message["To"] = ", ".join(to_addresses) if to_addresses else "undisclosed-recipients:;"
    if cc_addresses:
        message["Cc"] = ", ".join(cc_addresses)
    # BCC is intentionally not exposed as a visible header; these addresses are supplied only in the SMTP envelope.
    message["Subject"] = subject
    message.set_content(body)
    message.add_alternative(html_body, subtype="html")
    html_part = message.get_payload()[-1]
    for identifier in inline_ids:
        attachment = uploads_by_id[identifier]
        _, subtype = attachment["mime_type"].split("/", 1)
        html_part.add_related(
            attachment["content"], maintype="image", subtype=subtype,
            cid=f"<{identifier}>", filename=attachment["filename"], disposition="inline"
        )
    inline_set = set(inline_ids)
    for attachment in attachments:
        if str(attachment.get("upload_id") or "").lower() in inline_set:
            continue
        maintype, subtype = attachment["mime_type"].split("/", 1)
        message.add_attachment(attachment["content"], maintype=maintype, subtype=subtype, filename=attachment["filename"])
    return message, all_recipients

def smtp_connect():
    smtp = smtplib.SMTP_SSL("smtp.strato.de", 465, timeout=35, context=ssl.create_default_context())
    smtp.login(SMTP_USER, SMTP_PASSWORD)
    return smtp


def claim_outbox(limit=MAX_BATCH_SIZE):
    return api("POST", "rpc/claim_mail_composer_outbox", {"p_limit": limit}) or []


def update_outbox(mail_id, status, error=None, next_attempt_at=None):
    body = {"status": status, "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(), "error": (error or "")[:1000] or None}
    if status == "sent":
        body["sent_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    if next_attempt_at:
        body["next_attempt_at"] = next_attempt_at.isoformat()
    api("PATCH", f"mail_composer_outbox?id=eq.{quote(str(mail_id), safe='-')}", body, "return=minimal")


def delete_storage_object(path):
    request = Request(
        f"{SUPABASE_URL}/storage/v1/object/mail-composer-files",
        data=json.dumps({"prefixes": [path]}).encode("utf-8"),
        headers={**api_headers(), "Content-Type": "application/json"},
        method="DELETE",
    )
    try:
        with urlopen(request, timeout=30) as response:
            response.read()
    except (HTTPError, URLError) as exc:
        detail = exc.read(1000).decode("utf-8", "replace") if isinstance(exc, HTTPError) else str(exc)
        raise RuntimeError(f"Dateiobjekt konnte nicht entfernt werden: {detail}") from exc


def cleanup_upload_rows(uploads):
    removed_ids = []
    for row in uploads:
        try:
            delete_storage_object(row["storage_path"])
            if UUID_RE.fullmatch(str(row.get("id") or "")):
                removed_ids.append(str(row["id"]))
        except Exception as exc:
            print(f"Aufräumen eines Mailanhangs fehlgeschlagen: {row.get('id')}: {exc}", file=sys.stderr)
    if removed_ids:
        api("DELETE", f"mail_composer_uploads?id=in.({','.join(removed_ids)})", prefer="return=minimal")


def cleanup_expired_uploads():
    cutoff = quote(dt.datetime.now(dt.timezone.utc).isoformat(), safe=":.-")
    rows = api("GET", f"mail_composer_uploads?select=id,storage_path&expires_at=lt.{cutoff}&limit=100") or []
    if rows:
        cleanup_upload_rows(rows)
        print(f"Abgelaufene manuelle Mailanhänge entfernt: {len(rows)}")


def cleanup_sent_uploads(item):
    campaign_id = str(item.get("campaign_id") or "")
    if campaign_id:
        if not UUID_RE.fullmatch(campaign_id):
            return
        active = api("GET", f"mail_composer_outbox?select=id&campaign_id=eq.{quote(campaign_id, safe='-')}&status=in.(pending,sending)&limit=1") or []
        if active:
            return
        uploads = api("GET", f"mail_composer_uploads?select=id,storage_path&queued_campaign_id=eq.{quote(campaign_id, safe='-')}&limit=10") or []
        if uploads:
            cleanup_upload_rows(uploads)
        return
    ids = item.get("upload_ids") or []
    if not ids:
        return
    mail_id = quote(str(item.get("id") or ""), safe="-")
    filter_ids = ",".join(ids)
    rows = api("GET", f"mail_composer_uploads?select=id,storage_path&id=in.({filter_ids})&queued_mail_id=eq.{mail_id}") or []
    if rows:
        cleanup_upload_rows(rows)


def best_effort_cleanup_uploads(item):
    try:
        cleanup_sent_uploads(item)
    except Exception as exc:
        print(f"Aufräumen von Composer-Anhängen fehlgeschlagen: {item.get('id')}: {exc}", file=sys.stderr)


def recover_stale_claims():
    cutoff = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)).isoformat()
    api("PATCH", f"mail_composer_outbox?status=eq.sending&updated_at=lt.{quote(cutoff, safe=':.-')}",
        {"status": "pending", "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(), "error": "Erneut eingereiht nach unterbrochenem Versand."},
        "return=minimal")


class RefusedRecipients(RuntimeError):
    pass


def process():
    cleanup_expired_uploads()
    recover_stale_claims()
    now_filter = quote(dt.datetime.now(dt.timezone.utc).isoformat(), safe=":.-")
    pending = api("GET", f"mail_composer_outbox?select=id&status=eq.pending&next_attempt_at=lte.{now_filter}&limit=1") or []
    if not pending:
        print("Keine persönlichen E-Mails in der Warteschlange.")
        return
    smtp = smtp_connect()
    try:
        while True:
            batch = claim_outbox(MAX_BATCH_SIZE)
            if not batch:
                break
            for index, item in enumerate(batch):
                try:
                    attachments = load_attachments(item)
                    message, envelope = build_message(item, attachments)
                    refused = smtp.send_message(message, to_addrs=envelope)
                    if refused:
                        details = []
                        for address, (code, response) in refused.items():
                            if isinstance(response, bytes):
                                response = response.decode("utf-8", "replace")
                            details.append(f"{address} ({code}): {response}")
                        raise RefusedRecipients("SMTP hat Empfänger abgelehnt; bereits angenommene Empfänger wurden nicht erneut versendet: " + "; ".join(details))
                    update_outbox(item["id"], "sent")
                    best_effort_cleanup_uploads(item)
                    print(f"Composer-Mail vom SMTP-Server angenommen: {item['id']}")
                except RefusedRecipients as exc:
                    update_outbox(item["id"], "failed", str(exc))
                    best_effort_cleanup_uploads(item)
                    print(f"Composer-Mail teilweise abgelehnt: {item.get('id')}", file=sys.stderr)
                except Exception as exc:
                    error = str(exc)[:1000]
                    attempt = int(item.get("attempt_count") or 1)
                    if attempt < 5:
                        delay_minutes = min(5 * (2 ** (attempt - 1)), 60)
                        retry_at = dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=delay_minutes)
                        update_outbox(item["id"], "pending", error, retry_at)
                        print(f"Composer-Mail fehlgeschlagen; neuer Versuch ab {retry_at.isoformat()}: {item.get('id')}: {error}", file=sys.stderr)
                    else:
                        update_outbox(item["id"], "failed", error)
                        best_effort_cleanup_uploads(item)
                        print(f"Composer-Mail nach fünf Versuchen endgültig fehlgeschlagen: {item.get('id')}: {error}", file=sys.stderr)
                finally:
                    if index < len(batch) - 1:
                        time.sleep(SEND_INTERVAL_SECONDS)
            break
    finally:
        try:
            smtp.quit()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        process()
    except Exception as error:
        print(f"Composer-Versandlauf fehlgeschlagen: {error}", file=sys.stderr)
        sys.exit(1)
