import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeHtmlEntities,
  htmlToReadableText,
  isPrivateOrReservedIp,
  parseDuckDuckGoHtml,
  unwrapDuckDuckGoUrl,
  validateSafePublicHttpUrl,
} from './freeWebSearch.ts';

test('isPrivateOrReservedIp blocks loopback, private, link-local, metadata, and IPv6 local addresses', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('100.64.0.1'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
});

test('validateSafePublicHttpUrl allows public http/https URLs and blocks unsafe schemes or hosts', () => {
  assert.equal(validateSafePublicHttpUrl('https://developer.mozilla.org/en-US/').valid, true);
  assert.equal(validateSafePublicHttpUrl('http://example.com/docs').valid, true);

  assert.equal(validateSafePublicHttpUrl('javascript:alert(1)').valid, false);
  assert.equal(validateSafePublicHttpUrl('file:///etc/passwd').valid, false);
  assert.equal(validateSafePublicHttpUrl('http://localhost:3000').valid, false);
  assert.equal(validateSafePublicHttpUrl('http://127.0.0.1/admin').valid, false);
  assert.equal(validateSafePublicHttpUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateSafePublicHttpUrl('https://user:pass@example.com').valid, false);
  assert.equal(validateSafePublicHttpUrl('https://service.internal/secret').valid, false);
});

test('unwrapDuckDuckGoUrl unwraps real redirect targets and rejects ads or unsafe URLs', () => {
  const unwrapped = unwrapDuckDuckGoUrl(
    '//duckduckgo.com/l/?uddg=https%3A%2F%2Ftailwindcss.com%2Fdocs%2Fgrid%2Dcolumn&amp;rut=abc123'
  );
  assert.equal(unwrapped, 'https://tailwindcss.com/docs/grid-column');

  assert.equal(unwrapDuckDuckGoUrl('//duckduckgo.com/y.js?ad_provider=test'), null);
  assert.equal(unwrapDuckDuckGoUrl('//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%3A3000'), null);
  assert.equal(unwrapDuckDuckGoUrl('javascript:alert(1)'), null);
});

test('parseDuckDuckGoHtml extracts titles, clean URLs, and decoded snippets', () => {
  const sampleHtml = `
    <div class="result">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftailwindcss.com%2Fdocs%2Fgrid&amp;rut=1">Grid &amp; Flexbox Guide</a>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftailwindcss.com%2Fdocs%2Fgrid&amp;rut=1">Learn <b>CSS Grid</b> &quot;utilities&quot; fast.</a>
    </div>
    <div class="result">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/y.js?ad=1">Sponsored Ad</a>
      <a class="result__snippet" href="//duckduckgo.com/y.js?ad=1">Buy now</a>
    </div>
    <div class="result">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdeveloper.mozilla.org%2Fen-US%2Fdocs%2FWeb%2FCSS&amp;rut=2">MDN CSS</a>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdeveloper.mozilla.org%2Fen-US%2Fdocs%2FWeb%2FCSS&amp;rut=2">Official CSS reference.</a>
    </div>
  `;

  const results = parseDuckDuckGoHtml(sampleHtml, 5);
  assert.equal(results.length, 2);
  assert.deepEqual(results[0], {
    title: 'Grid & Flexbox Guide',
    url: 'https://tailwindcss.com/docs/grid',
    snippet: 'Learn CSS Grid "utilities" fast.',
    source: 'DuckDuckGo',
  });
  assert.equal(results[1].url, 'https://developer.mozilla.org/en-US/docs/Web/CSS');
  assert.equal(parseDuckDuckGoHtml('<div class="anomaly-modal">captcha</div>', 5).length, 0);
});

test('htmlToReadableText strips scripts/styles/chrome, decodes entities, and truncates cleanly', () => {
  const html = `
    <html>
      <head><title>Test &amp; Docs</title><style>.a{color:red}</style></head>
      <body>
        <nav><a href="/">Skip to main content</a></nav>
        <header>Site Header</header>
        <script>console.log("secret")</script>
        <h1>Hello World</h1>
        <p>First &quot;paragraph&quot;.</p>
        <footer>Copyright notice</footer>
      </body>
    </html>
  `;
  const parsed = htmlToReadableText(html, 500);
  assert.equal(parsed.title, 'Test & Docs');
  assert.equal(parsed.truncated, false);
  assert.match(parsed.text, /Hello World/);
  assert.match(parsed.text, /First "paragraph"\./);
  assert.doesNotMatch(parsed.text, /console\.log/);
  assert.doesNotMatch(parsed.text, /color:red/);
  assert.doesNotMatch(parsed.text, /Skip to main content/);
  assert.doesNotMatch(parsed.text, /Copyright notice/);

  const short = htmlToReadableText(html, 12);
  assert.equal(short.truncated, true);
  assert.match(short.text, /\.\.\.\[truncated\]$/);
  assert.equal(decodeHtmlEntities('A&#39;s &#x26; B'), "A's & B");
});
