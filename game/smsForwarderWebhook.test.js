'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const sms = require('./smsForwarderWebhook');
const receipts = require('./depositReceipt');

const SECRET = 'AMAR123123';
const SAMPLE = 'Dear customer you have received 1,500.00 ETB. FTABC12345 credited into your account.';

const built = sms.smsForwarderWebhookUrl('https://amar-bingo.onrender.com/', SECRET);
assert.strictEqual(
    built,
    'https://amar-bingo.onrender.com/api/webhook/android-sms-AMAR04?secret=' + encodeURIComponent(SECRET)
);
assert.strictEqual(sms.SMS_WEBHOOK_PATH, '/api/webhook/android-sms-AMAR04');
assert.ok(sms.SMS_WEBHOOK_PATHS.indexOf(sms.SMS_WEBHOOK_PATH) !== -1);
assert.ok(sms.SMS_WEBHOOK_PATHS.indexOf('/api/webhook/android-sms-Tside04') !== -1);

assert.strictEqual(sms.extractForwardedSms({}, { content: SAMPLE }), SAMPLE);
assert.strictEqual(sms.extractForwardedSms({ content: SAMPLE }, undefined), SAMPLE);
assert.strictEqual(sms.extractForwardedSms({}, { message: ' via message ' }), ' via message ');
assert.strictEqual(sms.extractForwardedSms({}, { text: 'via text' }), 'via text');
assert.strictEqual(sms.extractForwardedSms({}, { msg: 'via msg' }), 'via msg');
assert.strictEqual(sms.extractForwardedSms({}, undefined), '');
assert.strictEqual(sms.extractForwardedSms({}, 'from=251900000000&content=' + encodeURIComponent(SAMPLE)), SAMPLE);
assert.strictEqual(sms.extractForwardedSms({}, JSON.stringify({ content: SAMPLE, from: '127' })), SAMPLE);
assert.strictEqual(sms.extractWebhookSecret({ secret: SECRET }, undefined, {}), SECRET);
assert.strictEqual(sms.extractWebhookSecret({}, { secret: SECRET }, {}), SECRET);
assert.strictEqual(sms.extractWebhookSecret({}, undefined, { 'x-webhook-secret': SECRET }), SECRET);
assert.strictEqual(sms.extractWebhookSecret({}, undefined, {}), '');

const AMHARIC_IN = 'ውድ ደንበኛ፣ ከ ABEBE KEBEDE(2519****1234) ብር 100.00 ተቀብለዋል። የግብይት ቁጥር DAV4D0PVWS ነው። የአሁኑ ቀሪ ሂሳብ ብር 500.00 ነው።';
const AMHARIC_OUT = 'ውድ ABEBE፣ ወደ KEBEDE CHALA ብር 500.00 አስተላልፈዋል። የግብይት ቁጥር DB25ELPHRL።';
const CBE_LONG = 'Dear Customer your Account 1*********1234 has been Credited with ETB 500.00. https://apps.cbe.com.et:100/?id=FT260708LN6D7462222';
const CBE_BIRR = 'Dear Customer You have received 150.00Birr from JOHN DOE. Txn ID CBE12AB34. Balance 400.00Birr.';
const RECEIVED_TRANSFER = 'You have received a transfer of ETB 100.00. Transaction number is DAV4D0PVWS.';
assert.strictEqual(receipts.isReceivingBankSms(AMHARIC_IN), true);
assert.strictEqual(receipts.isOutboundBankSms(AMHARIC_OUT), true);
assert.strictEqual(receipts.getTxRef(AMHARIC_IN), 'DAV4D0PVWS');
assert.strictEqual(receipts.getBankAmount(AMHARIC_IN), 100);
assert.strictEqual(receipts.getTxRef(CBE_LONG), 'FT260708LN6D7462222');
assert.strictEqual(receipts.getTxRef(CBE_BIRR), 'CBE12AB34');
assert.strictEqual(receipts.isLegitimateDepositReceipt(AMHARIC_IN), true);
assert.strictEqual(receipts.isLegitimateDepositReceipt(AMHARIC_OUT), false);
assert.strictEqual(receipts.isLegitimateDepositReceipt(RECEIVED_TRANSFER), true);

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'public', 'admin.html'), 'utf8');
assert.ok(serverSrc.includes('smsForwarderWebhook.SMS_WEBHOOK_PATHS'));
assert.ok(serverSrc.includes('smsForwarderWebhook.createHandler'));
assert.ok(serverSrc.includes("express.text({ type: ['text/plain', 'text/*'], limit: '1mb' })"));
assert.ok(!/app\.all\('\/api\/webhook\/android-sms-Tside04'/.test(serverSrc));
assert.ok(admin.includes('/api/webhook/android-sms-AMAR04'));
assert.ok(admin.includes('<b>content</b>'));
assert.ok(admin.includes('Unauthorized'));
assert.ok(!admin.includes('android-sms-Tside04'));

function listen(app) {
    return new Promise((resolve) => {
        const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
}

function request(server, options) {
    const address = server.address();
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: '127.0.0.1',
            port: address.port,
            path: options.path,
            method: options.method || 'POST',
            headers: options.headers || {}
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (e) { json = null; }
                resolve({ status: res.statusCode, json: json, text: text });
            });
        });
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
    });
}

async function main() {
    const saved = [];
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(express.urlencoded({ extended: true, limit: '1mb' }));
    app.use(express.text({ type: ['text/plain', 'text/*'], limit: '1mb' }));
    app.all(sms.SMS_WEBHOOK_PATHS, sms.createHandler({
        secret: SECRET,
        isReceivingBankSms: receipts.isReceivingBankSms,
        isOutboundBankSms: receipts.isOutboundBankSms,
        getTxRef: receipts.getTxRef,
        getBankAmount: receipts.getBankAmount,
        onSms: async (row) => { saved.push(row); }
    }));

    const server = await listen(app);
    try {
        const form = 'from=127&content=' + encodeURIComponent(SAMPLE) + '&timestamp=1';
        const posted = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
            body: form
        });
        assert.strictEqual(posted.status, 200);
        assert.strictEqual(posted.json.success, true);
        assert.strictEqual(posted.json.txRef, 'FTABC12345');
        assert.strictEqual(posted.json.amount, 1500);
        assert.strictEqual(saved.length, 1);
        assert.strictEqual(saved[0].message, SAMPLE);

        const legacy = await request(server, {
            method: 'GET',
            path: sms.SMS_WEBHOOK_LEGACY_PATH + '?secret=' + encodeURIComponent(SECRET) + '&content=' + encodeURIComponent(SAMPLE)
        });
        assert.strictEqual(legacy.status, 200);
        assert.strictEqual(legacy.json.success, true);
        assert.strictEqual(saved.length, 2);

        const jsonBody = JSON.stringify({ from: 'CBE', content: SAMPLE });
        const asJson = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonBody) },
            body: jsonBody
        });
        assert.strictEqual(asJson.status, 200);
        assert.strictEqual(asJson.json.success, true);

        const missing = await request(server, {
            method: 'GET',
            path: sms.SMS_WEBHOOK_PATH + '?content=' + encodeURIComponent(SAMPLE)
        });
        assert.strictEqual(missing.status, 401);
        assert.strictEqual(missing.json.error, 'Unauthorized');
        assert.ok(missing.json.msg.indexOf('?secret=') !== -1);

        const slackSms = 'Dear Tadele You have received ETB 20.00 from Tsehay. FT20TADE1 credited into your account.';
        const slackBody = JSON.stringify({ text: slackSms });
        const slackHeaders = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(slackBody) };
        const slackDenied = await request(server, {
            path: sms.SMS_WEBHOOK_PATH,
            headers: slackHeaders,
            body: slackBody
        });
        assert.strictEqual(slackDenied.status, 401);
        assert.strictEqual(slackDenied.json.error, 'Unauthorized');

        const slackOk = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: slackHeaders,
            body: slackBody
        });
        assert.strictEqual(slackOk.status, 200);
        assert.strictEqual(slackOk.json.success, true);
        assert.strictEqual(slackOk.json.amount, 20);
        assert.strictEqual(slackOk.json.txRef, 'FT20TADE1');

        const slackPath = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '/' + encodeURIComponent(SECRET),
            headers: slackHeaders,
            body: slackBody
        });
        assert.strictEqual(slackPath.status, 200);
        assert.strictEqual(slackPath.json.success, true);

        const timestamp = String(Date.now());
        const sign = crypto.createHmac('sha256', SECRET).update(timestamp + '\n' + SECRET).digest('base64');
        const signed = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?timestamp=' + timestamp + '&sign=' + encodeURIComponent(sign),
            headers: slackHeaders,
            body: slackBody
        });
        assert.strictEqual(signed.status, 200);
        assert.strictEqual(signed.json.success, true);

        const stale = String(Date.now() - (3 * 60 * 60 * 1000));
        const staleSign = crypto.createHmac('sha256', SECRET).update(stale + '\n' + SECRET).digest('base64');
        const expired = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?timestamp=' + stale + '&sign=' + encodeURIComponent(staleSign),
            headers: slackHeaders,
            body: slackBody
        });
        assert.strictEqual(expired.status, 401);

        const emptyBody = 'from=127';
        const empty = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(emptyBody) },
            body: emptyBody
        });
        assert.strictEqual(empty.status, 200);
        assert.strictEqual(empty.json.success, false);
        assert.strictEqual(empty.json.msg, 'Empty message');

        const outbound = 'You transferred 200 ETB FTXYZ99999 out of your account';
        const sent = await request(server, {
            method: 'GET',
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET) + '&content=' + encodeURIComponent(outbound)
        });
        assert.strictEqual(sent.status, 200);
        assert.strictEqual(sent.json.msg, 'Not a receiving message');

        const amharicBody = 'from=127&content=' + encodeURIComponent(AMHARIC_IN);
        const amharic = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(amharicBody) },
            body: amharicBody
        });
        assert.strictEqual(amharic.status, 200);
        assert.strictEqual(amharic.json.success, true);
        assert.strictEqual(amharic.json.txRef, 'DAV4D0PVWS');
        assert.strictEqual(amharic.json.amount, 100);

        const amharicSent = 'from=127&content=' + encodeURIComponent(AMHARIC_OUT);
        const sentAm = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(amharicSent) },
            body: amharicSent
        });
        assert.strictEqual(sentAm.status, 200);
        assert.strictEqual(sentAm.json.msg, 'Not a receiving message');

        const cbeBody = JSON.stringify({ text: CBE_LONG });
        const cbe = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(cbeBody) },
            body: cbeBody
        });
        assert.strictEqual(cbe.status, 200);
        assert.strictEqual(cbe.json.success, true);
        assert.strictEqual(cbe.json.txRef, 'FT260708LN6D7462222');
        assert.strictEqual(cbe.json.amount, 500);

        const transferIn = JSON.stringify({ content: RECEIVED_TRANSFER });
        const keptTransfer = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(transferIn) },
            body: transferIn
        });
        assert.strictEqual(keptTransfer.status, 200);
        assert.strictEqual(keptTransfer.json.success, true);
        assert.strictEqual(keptTransfer.json.txRef, 'DAV4D0PVWS');

        const plain = await request(server, {
            path: sms.SMS_WEBHOOK_PATH + '?secret=' + encodeURIComponent(SECRET),
            headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(SAMPLE) },
            body: SAMPLE
        });
        assert.strictEqual(plain.status, 200);
        assert.strictEqual(plain.json.success, true);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }

    console.log('sms forwarder webhook ok');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
