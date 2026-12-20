// Behaviour tests for the Google Search helpers (content/google-search): nhận diện trang /search và ghép URL
// lọc theo thời gian. Module thật chạy trong vm sandbox; bộ nạp module nằm ở unblock-google-helpers.js.
const vm = require('vm');

const { load } = require('./unblock-google-helpers.js');

// content/google-search reads window.location when called, and the floating helper once at load.
const loadGoogleSearch = (href) => {
    const url = new URL(href);
    const sandbox = {
        URL,
        window: { location: { href, protocol: url.protocol, hostname: url.hostname, pathname: url.pathname } },
        GestureExtension: {
            features: {},
            shared: {
                floatingCore: { createPositionStorage: () => ({ load: async () => ({}), save() {} }) }
            }
        }
    };
    vm.createContext(sandbox);
    load(sandbox, 'content/google-search/index.js');
    return sandbox.GestureExtension.googleSearch;
};

module.exports = async ({ runTest, assert }) => {
    await runTest('googleSearch: chỉ nhận trang /search của google.com, không nhận /maps hay trang chủ', () => {
        const at = (href) => loadGoogleSearch(href);
        assert.equal(at('https://www.google.com/search?q=mèo').isGoogleSearchPage(), true);
        assert.equal(at('https://google.com/search?q=mèo').isGoogleSearchPage(), true);
        assert.equal(at('https://www.google.com/maps').isGoogleSearchPage(), false);
        assert.equal(at('https://www.google.com/').isGoogleSearchPage(), false);
        assert.equal(at('https://example.com/search?q=mèo').isGoogleSearchPage(), false);
        assert.equal(at('https://www.google.co.uk/search?q=mèo').isGoogleSearchPage(), true, 'google.co.uk');
        assert.equal(at('https://www.google.com.vn/search?q=mèo').isGoogleSearchPage(), true, 'google.com.vn');
        assert.equal(at('https://www.google.com/search/?q=mèo').isGoogleSearchPage(), true, 'dấu / cuối sau /search');
        assert.equal(at('https://evilgoogle.com/search?q=mèo').isGoogleSearchPage(), false, 'host giả mạo tiền tố');
        assert.equal(at('https://notgoogle.com/search?q=mèo').isGoogleSearchPage(), false, 'host giả mạo tiền tố');
        assert.equal(at('https://google.com.evil.com/search?q=mèo').isGoogleSearchPage(), false, 'host giả mạo hậu tố');
        assert.equal(at('http://www.google.com/search?q=mèo').isGoogleSearchPage(), true, 'http vẫn nhận diện');
    });

    await runTest('googleSearch: buildTimeFilterUrl thay qdr: cũ nhưng giữ li:1 và các tham số khác', () => {
        const { buildTimeFilterUrl } = loadGoogleSearch('https://www.google.com/search?q=m%C3%A8o');
        const href = 'https://www.google.com/search?q=m%C3%A8o&tbs=qdr:d,li:1';
        const tbsAfter = (unit, amount) => new URL(buildTimeFilterUrl(href, unit, amount)).searchParams.get('tbs');

        assert.equal(tbsAfter('w', 2), 'li:1,qdr:w2');
        assert.equal(tbsAfter('h', 1), 'li:1,qdr:h');
        assert.equal(new URL(buildTimeFilterUrl(href, 'y', 1)).searchParams.get('q'), 'mèo', 'other query params survive');
        assert.equal(
            new URL(buildTimeFilterUrl('https://www.google.com/search?q=x', 'm', 3)).searchParams.get('tbs'),
            'qdr:m3',
            'no stray comma when tbs was missing'
        );
    });

    await runTest('googleSearch: buildTimeFilterUrl gộp tbs lặp, bỏ QDR cũ viết hoa/mã hoá, giữ hash', () => {
        const { buildTimeFilterUrl } = loadGoogleSearch('https://www.google.com/search?q=x');
        // Hai tham số tbs lặp nhau (%2C/%3A đã mã hoá) phải gộp thành một, qdr cũ bị thay đúng một lần.
        const merged = buildTimeFilterUrl('https://www.google.com/search?q=x&tbs=li%3A1&tbs=QDR%3Ad#frag', 'm', 3);
        const mergedUrl = new URL(merged);
        assert.equal(mergedUrl.searchParams.get('tbs'), 'li:1,qdr:m3');
        assert.equal(mergedUrl.searchParams.getAll('tbs').length, 1, 'chỉ còn một tham số tbs');
        assert.equal(mergedUrl.hash, '#frag', 'hash được giữ nguyên');
        assert.equal(mergedUrl.searchParams.get('q'), 'x', 'tham số khác giữ nguyên');
    });
};
