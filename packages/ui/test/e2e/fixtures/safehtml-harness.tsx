// SafeHtml 测试页：恶意正文 + 一张需经 blob: 加载的图片 + 一个绕过清洗、只靠沙箱与 CSP 的裸 iframe。
import { render } from 'preact';
import '../../../../design/generated/tokens.css';
import '../../../src/styles/base.css';
import { SafeHtml, sanitize } from '../../../src/components/SafeHtml.tsx';
import { FRAME_SANDBOX, srcdocFor } from '../../../src/components/safehtml.ts';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const EVIL = `<h2>教务通知</h2><p onclick="parent.__pwned=1">正文 <a href="https://example.invalid/page">安全链接</a> <a href="javascript:parent.__pwned=2">坏链接</a></p>
<img src="https://img.example.invalid/a.png" alt="图">
<img src="https://tracker.example.invalid/t.gif" onerror="parent.__pwned=3">
<script>parent.__pwned=4</script><style>body{display:none}</style>
<iframe src="https://evil.example.invalid/"></iframe><svg><script>parent.__pwned=5</script></svg>
<form action="https://evil.example.invalid/"><input name="x"></form>
<img src="x" onerror="parent.__pwned=6"><p style="background:url(https://evil.example.invalid/bg)">带样式</p>
<table><tr><td>表格</td></tr></table>`;
const w = window as unknown as { __links: string[]; __pwned: number };
w.__links = []; w.__pwned = 0;
(window as unknown as { __sanitize: typeof sanitize }).__sanitize = sanitize; // 模糊测试入口

function Raw() {
  // 不经清洗：验证仅靠 sandbox（无 allow-scripts）+ srcdoc 内 CSP 也执行不了脚本、发不出外部请求
  return <iframe id="raw" sandbox={FRAME_SANDBOX} srcdoc={srcdocFor(EVIL)} title="raw" />;
}
render(
  <div>
    <SafeHtml html={EVIL} images={[{ id: 'i1', url: 'https://img.example.invalid/a.png' }]} loadImage={async () => ({ mime: 'image/png', data: PIXEL })} onLink={u => w.__links.push(u)} title="通知正文" />
    {!location.search.includes('noraw') && <Raw />}
  </div>,
  document.getElementById('app')!,
);
