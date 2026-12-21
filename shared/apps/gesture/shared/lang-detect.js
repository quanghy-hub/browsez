(() => {
    const ext = globalThis.GestureExtension;

    // Chữ có dấu tiếng Việt (fr/es/pt/ro cũng có é, à, â, ă…) và chữ đặc trưng của tiếng Việt (đ, ơ, ư, ạ, ẽ…).
    const VI_ACCENTED_WORD = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/iu;
    // Bỏ `ă` trần khỏi dấu riêng để tránh bắt nhầm tiếng Romania (casă, mică, Bună).
    const VI_DISTINCT_WORD = /[đơưạảằắẳẵặầấẩẫậẹẻẽệểễềếỉĩịọỏồốổỗộờớởỡợụủũựửữừứỳỵỷỹ]/iu;
    // Từ tiếng Việt phổ biến chỉ dùng dấu giao thoa (à, â, ê, ô, ì…); loại trừ `là`, `à` để không nhầm tiếng Pháp.
    const VI_COMMON_DIACRITIC_WORDS = new Set([
        'tôi',
        'yêu',
        'viên',
        'cô',
        'tên',
        'gì',
        'ông',
        'bà',
        'chào',
        'không',
        'làm',
        'này',
        'nên',
        'hôm',
        'ngày',
        'mình',
        'nhà',
        'lên',
        'thôi',
        'quá',
        'chúng',
        'còn'
    ]);

    // Tiếng Việt khi ≥30% từ có dấu và có dấu riêng tiếng Việt hoặc từ tiếng Việt phổ biến có dấu giao thoa.
    const isMostlyVietnamese = (text) => {
        const normalized = String(text || '').normalize('NFC');
        const words = normalized.match(/\p{L}+/gu) || [];
        if (!words.length) {
            return false;
        }
        const accentedCount = words.filter((word) => VI_ACCENTED_WORD.test(word)).length;
        return (
            accentedCount / words.length >= 0.3 &&
            words.some((word) => VI_DISTINCT_WORD.test(word) || VI_COMMON_DIACRITIC_WORDS.has(word.toLowerCase()))
        );
    };

    ext.shared = ext.shared || {};
    ext.shared.langDetect = {
        isMostlyVietnamese
    };
})();
