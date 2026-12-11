(() => {
    const ext = globalThis.GestureExtension;

    // Chữ có dấu tiếng Việt (fr/es/pt cũng có é, à, â…) và chữ chỉ có trong tiếng Việt (đ, ơ, ư, ạ…)
    const VI_ACCENTED_WORD = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/iu;
    const VI_DISTINCT_WORD = /[đăơưạảặẳẵằắậẩẫầấẹẻẽệểễềếịỉĩọỏộổỗồốợởỡờớụủũựửữừứỳỵỷỹ]/iu;

    // Tiếng Việt khi ≥30% từ có dấu và có ít nhất một từ mang dấu riêng của tiếng Việt
    const isMostlyVietnamese = (text) => {
        const words = String(text || '').match(/\p{L}+/gu) || [];
        if (!words.length) {
            return false;
        }
        const accentedCount = words.filter((word) => VI_ACCENTED_WORD.test(word)).length;
        return accentedCount / words.length >= 0.3 && words.some((word) => VI_DISTINCT_WORD.test(word));
    };

    ext.shared = ext.shared || {};
    ext.shared.langDetect = {
        VI_ACCENTED_WORD,
        VI_DISTINCT_WORD,
        isMostlyVietnamese
    };
})();
