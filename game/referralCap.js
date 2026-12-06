'use strict';

// Normal invite links used to stop after 5 signups on the same Ethiopia day.
// That cap is gone: every new signup through the normal link is allowed.
const MAX_SIGNUPS_PER_LINK_PER_DAY = Infinity;
const REFERRAL_LIMIT_MESSAGE = 'Daily referral invite limit reached for this link';

/**
 * `successfulToday` is how many registrations this link already completed
 * inside the current day window. The normal link no longer has a daily cap.
 * Pass a finite `max` only when a caller still wants a ceiling.
 */
function referralSignupDecision(successfulToday, max) {
    const count = Math.max(0, Number(successfulToday) || 0);
    const cap = max == null || !Number.isFinite(Number(max)) ? Infinity : Number(max);
    if (Number.isFinite(cap) && count >= cap) {
        return {
            allowed: false,
            message: REFERRAL_LIMIT_MESSAGE,
            successfulToday: count,
            max: cap
        };
    }
    return {
        allowed: true,
        message: '',
        successfulToday: count,
        max: cap,
        nextCount: count + 1
    };
}

module.exports = {
    MAX_SIGNUPS_PER_LINK_PER_DAY,
    REFERRAL_LIMIT_MESSAGE,
    referralSignupDecision
};
