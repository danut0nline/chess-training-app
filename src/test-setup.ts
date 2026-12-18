// jsdom leaves <html lang> empty and Intl.DateTimeFormat throws on an empty
// locale, so page tests that import src/view/util.ts need a language.
if (typeof document !== 'undefined') document.documentElement.lang ||= 'en';
