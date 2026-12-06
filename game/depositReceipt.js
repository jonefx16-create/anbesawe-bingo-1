'use strict';

function isAmountFragment(token) {
    return /BIRR|TELEBIRR/.test(token) || /^(?:ETB|BIRR|BR)?\d+(?:BIRR|BR|ETB)?$/.test(token);
}

function labeledTxRef(msg) {
    const re = /(?:TRANSACTION(?:\s+NUMBER)?|TXN(?:\s*ID)?|REF(?:ERENCE)?(?:\s+NO)?|RECEIPT(?:\s+(?:NO|NUMBER))?)\s*(?:IS|:)?\s*([A-Z0-9]{6,24})/g;
    let match;
    while ((match = re.exec(msg))) {
        const token = match[1];
        if (!/\d/.test(token) || isAmountFragment(token)) continue;
        return token;
    }
    return null;
}

function getTxRef(text) {
    if (!text || typeof text !== 'string') return null;
    const msg = text.toUpperCase().replace(/\n/g, ' ');
    const labeled = labeledTxRef(msg);
    if (labeled) return labeled;
    // CBE receipt links use ids longer than 17 characters, such as FT260708LN6D7462222.
    const ftMatch = msg.match(/\b(FT[0-9A-Z]{5,22})\b/);
    if (ftMatch) return ftMatch[1];
    const matches = msg.match(/\b(?![A-Z]+\b)(?!\d+\b)[A-Z0-9]{6,15}\b/g) || [];
    for (let i = 0; i < matches.length; i++) {
        if (!isAmountFragment(matches[i])) return matches[i];
    }
    const exact = msg.replace(/\s+/g, '');
    if (exact.length >= 6 && exact.length <= 15 && !/^\d+$/.test(exact) && !isAmountFragment(exact)) return exact;
    return null;
}

function getBankAmount(text) {
    if (!text || typeof text !== 'string') return 0;
    const msg = text.toUpperCase().replace(/\n/g, ' ');
    const amtMatch = msg.match(/(?:ETB|BIRR|BR|ብር)\s*([\d,]+(?:\.\d+)?)/i)
        || msg.match(/([\d,]+(?:\.\d+)?)\s*(?:ETB|BIRR|BR|ብር)/i);
    if (amtMatch) return parseFloat(amtMatch[1].replace(/,/g, ''));
    return 0;
}

function isReceivingBankSms(text) {
    // ተቀብለዋል / ገቢ are the Amharic credit lines Telebirr and CBE send.
    return /received|credited|gebi|ገቢ|ተቀብለ|into your account|deposit/i.test(String(text || ''));
}

function isOutboundBankSms(text) {
    // አስተላልፈዋል / ከፍለዋል are the Amharic "you sent" and "you paid" lines.
    return /transfer|transferred|debited|out of your account|አስተላልፈ|ከፍለዋል|ወጪ\s*ተደርጓል/i.test(String(text || ''));
}

function isEmptySlip(smsText) {
    return !String(smsText || '').trim();
}

function isLegitimateDepositReceipt(smsText) {
    const text = String(smsText || '').trim();
    if (!text) return false;
    if (!getTxRef(text)) return false;
    if (getBankAmount(text) <= 0) return false;
    if (!isReceivingBankSms(text)) return false;
    if (isOutboundBankSms(text) && !/received|credited|ገቢ|ተቀብለ/i.test(text)) return false;
    return true;
}

function shouldPreservePendingDeposit(tx, bankTxRefs) {
    if (!tx) return false;
    if (isLegitimateDepositReceipt(tx.smsText)) return true;
    const ref = String(tx.txRef || '').toUpperCase().trim();
    if (!ref) return false;
    const bankSet = bankTxRefs instanceof Set
        ? bankTxRefs
        : new Set((bankTxRefs || []).map((r) => String(r || '').toUpperCase().trim()));
    return bankSet.has(ref);
}

module.exports = {
    getTxRef,
    getBankAmount,
    isReceivingBankSms,
    isOutboundBankSms,
    isEmptySlip,
    isLegitimateDepositReceipt,
    shouldPreservePendingDeposit
};
