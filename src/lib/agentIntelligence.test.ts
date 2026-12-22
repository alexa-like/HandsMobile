import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FALLBACK_AGENT_MODEL,
  FAST_AGENT_MODEL,
  LoopDetector,
  SMART_AGENT_MODEL,
  applyAtomicEdits,
  assessCommandRisk,
  compactConversationHistory,
  computeLineDiffStats,
  evaluateCommandApproval,
  extractFileOutline,
  formatMemoryForPrompt,
  formatPreviewErrorsForPrompt,
  mergeProjectMemory,
  normalizePlanSteps,
  parseProjectMemory,
  searchTextInFiles,
  selectAgentModel,
  sliceFileWithLineNumbers,
} from './agentIntelligence.ts';

test('normalizePlanSteps clamps and validates statuses', () => {
  const steps = normalizePlanSteps([
    { title: 'Inspect files', status: 'done' },
    { title: 'Write code', status: 'invalid-status' },
    { title: '', status: 'pending' },
  ]);
  assert.equal(steps.length, 2);
  assert.deepEqual(steps[0], { title: 'Inspect files', status: 'done' });
  assert.deepEqual(steps[1], { title: 'Write code', status: 'pending' });
});

test('project memory parse, merge, and format work cleanly', () => {
  const base = parseProjectMemory(
    JSON.stringify({ stack: 'React + Vite', conventions: ['Use TypeScript'], notes: [] })
  );
  const merged = mergeProjectMemory(base, {
    testCommand: 'npm test',
    conventions: ['Use TypeScript', 'Prefer small functions'],
    notes: ['Keep API keys server-side'],
  });
  assert.equal(merged.stack, 'React + Vite');
  assert.equal(merged.testCommand, 'npm test');
  assert.equal(merged.conventions.length, 2);
  const formatted = formatMemoryForPrompt(merged);
  assert.ok(formatted.includes('Build:') === false);
  assert.ok(formatted.includes('Test: npm test'));
  assert.ok(formatted.includes('Prefer small functions'));
});

test('sliceFileWithLineNumbers returns numbered slice and detects truncation', () => {
  const content = 'a\nb\nc\nd\ne';
  const res = sliceFileWithLineNumbers(content, 2, 4);
  assert.equal(res.text, '2: b\n3: c\n4: d');
  assert.equal(res.totalLines, 5);
  assert.equal(res.truncated, true);
});

test('applyAtomicEdits applies multiple edits or fails cleanly without partial mutation', () => {
  const okRes = applyAtomicEdits('hello world\nfoo bar', [
    { target: 'hello', replacement: 'hi' },
    { target: 'foo bar', replacement: 'baz qux' },
  ]);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.content, 'hi world\nbaz qux');
    assert.equal(okRes.appliedCount, 2);
  }

  const badRes = applyAtomicEdits('hello world', [
    { target: 'hello', replacement: 'hi' },
    { target: 'missing snippet', replacement: 'x' },
  ]);
  assert.equal(badRes.ok, false);
  if (!badRes.ok) {
    assert.equal(badRes.failedIndex, 1);
  }
});

test('searchTextInFiles finds case-insensitive and regex matches with line numbers', () => {
  const files = [
    { path: 'a.ts', content: 'const foo = 1;\nexport function bar() {}' },
    { path: 'b.ts', content: 'import { bar } from "./a";' },
  ];
  const plain = searchTextInFiles(files, 'BAR');
  assert.equal(plain.hits.length, 2);
  assert.equal(plain.hits[0].path, 'a.ts');
  assert.equal(plain.hits[0].line, 2);

  const rx = searchTextInFiles(files, 'export\\s+function\\s+\\w+', { isRegex: true });
  assert.equal(rx.hits.length, 1);
  assert.equal(rx.hits[0].path, 'a.ts');
});

test('LoopDetector triggers recovery hint after 3 identical failing tool calls', () => {
  const detector = new LoopDetector(3);
  assert.equal(detector.record('edit_file', { path: 'a.js' }, true, 'not found').stuck, false);
  assert.equal(detector.record('edit_file', { path: 'a.js' }, true, 'not found').stuck, false);
  const third = detector.record('edit_file', { path: 'a.js' }, true, 'not found');
  assert.equal(third.stuck, true);
  assert.ok(third.hint?.includes('Change strategy'));
});

test('assessCommandRisk blocks destructive commands and allows normal dev commands', () => {
  assert.equal(assessCommandRisk('rm -rf /').dangerous, true);
  assert.equal(assessCommandRisk('git push origin main --force').dangerous, true);
  assert.equal(assessCommandRisk('git reset --hard HEAD~2').dangerous, true);
  assert.equal(assessCommandRisk('npm run build').dangerous, false);
  assert.equal(assessCommandRisk('node --check app.js').dangerous, false);
});

test('selectAgentModel uses Cloudflare Workers AI primary and falls back to secondary Cloudflare model when stuck', () => {
  assert.equal(FAST_AGENT_MODEL, '@cf/zai-org/glm-4.7-flash');
  assert.equal(FALLBACK_AGENT_MODEL, '@cf/ibm-granite/granite-4.0-h-micro');
  assert.equal(selectAgentModel({ message: 'build me a task tracker app' }), SMART_AGENT_MODEL);
  assert.equal(selectAgentModel({ message: 'change button color to blue' }), SMART_AGENT_MODEL);
  assert.equal(selectAgentModel({ message: 'tiny fix', stuckCount: 1 }), SMART_AGENT_MODEL);
  assert.equal(selectAgentModel({ message: 'tiny fix', stuckCount: 2 }), FALLBACK_AGENT_MODEL);
});

test('extractFileOutline finds JS/TS and Python symbols with line numbers', () => {
  const tsSymbols = extractFileOutline(
    'App.tsx',
    'export interface User { id: string }\nexport function Dashboard() {}\nclass Store {}\nexport const VERSION = 1;'
  );
  assert.deepEqual(
    tsSymbols.map((s) => `${s.kind}:${s.name}@${s.line}`),
    ['interface:User@1', 'component:Dashboard@2', 'class:Store@3', 'export:VERSION@4']
  );

  const pySymbols = extractFileOutline('main.py', 'class App:\n    pass\nasync def run():\n    pass');
  assert.deepEqual(
    pySymbols.map((s) => `${s.kind}:${s.name}@${s.line}`),
    ['class:App@1', 'def:run@3']
  );
});

test('computeLineDiffStats counts changed lines and emits compact preview', () => {
  const diff = computeLineDiffStats('a\nb\nc\nd', 'a\nB\nC\nc\nd');
  assert.equal(diff.removed, 1);
  assert.equal(diff.added, 2);
  assert.ok(diff.preview.includes('@@ line 2 @@'));
  assert.ok(diff.preview.includes('- b'));
  assert.ok(diff.preview.includes('+ B'));
});

test('compactConversationHistory summarizes older messages and preserves recent ones', () => {
  const history = Array.from({ length: 14 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `message ${i + 1}`,
  }));
  const compacted = compactConversationHistory(history, 10);
  assert.ok(compacted.summary.includes('message 1'));
  assert.ok(compacted.summary.includes('message 4'));
  assert.ok(!compacted.recentText.includes('message 1\n'));
  assert.ok(compacted.recentText.includes('message 14'));
});

test('formatPreviewErrorsForPrompt formats error list cleanly', () => {
  const out = formatPreviewErrorsForPrompt([
    { message: 'TypeError: x is not a function', source: 'app.js', line: 12 },
  ]);
  assert.ok(out.includes('TypeError: x is not a function'));
  assert.ok(out.includes('app.js:line 12'));
  assert.equal(formatPreviewErrorsForPrompt([]), '');
});

test('evaluateCommandApproval blocks catastrophic, asks risky in ask_risky mode, allows in full_auto', () => {
  assert.equal(evaluateCommandApproval('rm -rf /', 'full_auto').decision, 'block');
  assert.equal(evaluateCommandApproval('git reset --hard HEAD~1', 'ask_risky').decision, 'ask');
  assert.equal(evaluateCommandApproval('git reset --hard HEAD~1', 'full_auto').decision, 'allow');
  assert.equal(evaluateCommandApproval('npm test', 'ask_risky').decision, 'allow');
});
