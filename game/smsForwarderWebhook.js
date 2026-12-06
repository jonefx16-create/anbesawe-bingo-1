'use strict';

const crypto = require('crypto');

// URL shown in admin and pasted into the SMS Forwarder app (WebServer).
const SMS_WEBHOOK_PATH = '/api/webhook/android-sms-AMAR04';
// Older copies of the admin help text told people to use this path.
const SMS_WEBHOOK_LEGACY_PATH = '/api/webhook/android-sms-Tside04';
const SMS_WEBHOOK_PATHS = [
    SMS_WEBHOOK_PATH,
    SMS_WEBHOOK_PATH + '/:webhookSecret',
    SMS_WEBHOOK_LEGACY_PATH,
    SMS_WEBHOOK_LEGACY_PATH + '/:webhookSecret'
];
const SIGN_MAX_AGE_MS = 60 * 60 * 1000;

// SmsForwarder (pppscn) default form/query field is `content`.
// `message` and `text` are the fields this server already documented.
const MESSAGE_KEYS = ['message', 'text', 'content', 'msg', 'sms', 'org_content', 'body'];

function smsForwarderWebhookUrl(webUrl, secret) {
    const base = String(webUrl || '').replace(/\/$/, '');
    return base + SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(String(secret == null ? '' : secret));
}

function asRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Buffer.isBuffer(value)) return {};
    return value;
}

function firstFilled(record) {
    if (!record) return '';
    for (let i = 0; i < MESSAGE_KEYS.length; i++) {
        const value = record[MESSAGE_KEYS[i]];
        if (typeof value === 'string' && value.trim()) return value;
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return '';
}

function parseLooseBody(body) {
    if (body == null) return {};
    if (typeof body === 'object') return asRecord(body);
    if (typeof body !== 'string') return {};
    const trimmed = body.trim();
    if (!trimmed) return {};
    if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object') return asRecord(parsed);
        } catch (e) { /* not JSON */ }
    }
    if (trimmed.indexOf('=') !== -1) {
        const params = new URLSearchParams(trimmed);
        const obj = {};
        let matched = false;
        params.forEach((value, key) => {
            if (MESSAGE_KEYS.indexOf(key) !== -1 || key === 'secret' || key === 'from') matched = true;
            if (obj[key] == null) obj[key] = value;
        });
        if (matched) return obj;
    }
    return { message: trimmed };
}

function extractForwardedSms(query, body) {
    const fromQuery = firstFilled(asRecord(query));
    if (fromQuery) return fromQuery;
    return firstFilled(parseLooseBody(body));
}

function firstString(value) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const found = firstString(value[i]);
            if (found) return found;
        }
    }
    return '';
}

function safeEqual(left, right) {
    const a = Buffer.from(String(left));
    const b = Buffer.from(String(right));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function extractWebhookSecret(query, body, headers) {
    const q = asRecord(query);
    const fromQuery = firstString(q.secret);
    if (fromQuery) return fromQuery;
    const parsed = parseLooseBody(body);
    const fromBody = firstString(parsed.secret);
    if (fromBody) return fromBody;
    const h = headers && typeof headers === 'object' ? headers : {};
    return firstString(h['x-webhook-secret'] || h['x-secret']);
}

// SMS Forwarder's Secret field does not send the secret. It sends timestamp + sign.
// sign = Base64(HmacSHA256(secret, timestamp + "\n" + secret)), then URL-encoded.
function smsForwarderSign(secret, timestamp) {
    return crypto.createHmac('sha256', String(secret))
        .update(String(timestamp) + '\n' + String(secret))
        .digest('base64');
}

function signIsValid(secret, query, body) {
    const q = asRecord(query);
    const b = parseLooseBody(body);
    const timestamp = firstString(q.timestamp) || firstString(b.timestamp);
    let sign = firstString(q.sign) || firstString(b.sign);
    if (!timestamp || !sign) return false;
    const ms = Number(timestamp);
    if (!Number.isFinite(ms)) return false;
    const when = ms < 1e12 ? ms * 1000 : ms;
    if (Math.abs(Date.now() - when) > SIGN_MAX_AGE_MS) return false;
    sign = sign.replace(/ /g, '+');
    try {
        const decoded = decodeURIComponent(sign);
        if (decoded) sign = decoded;
    } catch (e) { /* sign is already decoded */ }
    return safeEqual(smsForwarderSign(secret, timestamp), sign);
}

function isAuthorized(expected, req) {
    if (!expected) return false;
    const params = req && req.params ? req.params : {};
    const fromPath = firstString(params.webhookSecret);
    if (fromPath && safeEqual(fromPath, expected)) return true;
    const provided = extractWebhookSecret(req && req.query, req && req.body, req && req.headers);
    if (provided && safeEqual(provided, expected)) return true;
    return signIsValid(expected, req && req.query, req && req.body);
}

function createHandler(options) {
    const expected = options && options.secret;
    const onSms = options && options.onSms;
    const isReceiving = options.isReceivingBankSms;
    const isSending = options.isOutboundBankSms;
    const readTxRef = options.getTxRef;
    const readAmount = options.getBankAmount;

    return async function smsWebhook(req, res) {
        try {
            if (!isAuthorized(expected, req)) {
                return res.status(401).json({
                    error: 'Unauthorized',
                    msg: 'Add ?secret= to the Slack Webhook URL. Paste the full admin URL, including the secret.'
                });
            }

            const message = extractForwardedSms(req.query, req.body);
            if (!message) return res.json({ success: false, msg: 'Empty message' });

            // The phone app treats HTTP 200 as a successful forward. A credit that
            // only says ተቀብለዋል / ገቢ, or that also contains "transfer", used to
            // stop here, so the admin list never received it.
            if (!isReceiving(message)) {
                return res.json({ success: false, msg: 'Not a receiving message' });
            }
            if (isSending(message) && !/received|credited|ገቢ|ተቀብለ/i.test(message)) {
                return res.json({ success: false, msg: 'Not a receiving message' });
            }

            const txRef = readTxRef(message);
            const amount = readAmount(message);
            if (!(amount > 0) || !txRef) return res.json({ success: false, msg: 'Invalid TxRef or Amount' });

            await onSms({ message: message, txRef: txRef, amount: amount });
            res.json({ success: true, amount: amount, txRef: txRef });
        } catch (e) {
            res.status(500).json({ error: 'Server Error' });
        }
    };
}

module.exports = {
    SMS_WEBHOOK_PATH,
    SMS_WEBHOOK_LEGACY_PATH,
    SMS_WEBHOOK_PATHS,
    smsForwarderWebhookUrl,
    extractForwardedSms,
    extractWebhookSecret,
    smsForwarderSign,
    isAuthorized,
    createHandler
};
