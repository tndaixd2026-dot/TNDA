// 測試用的假擺位圖：和真的 3D 預演頁講一樣的話（ui/PlacePlan.tsx），真的那一份有真名，不放進公開的 repo。
//   EMBED：各組擺位，挑擺法、移動；沒有 EMBED：把收到的 PICKED、WORKS 寫在畫面上
export const PLAN_STUB = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>擺位圖</title></head><body style="margin:0;padding:16px;font:16px sans-serif">
<div id="app"></div>
<script>
const app = document.getElementById('app');
const NAMES = ['', '擺法：中間', '擺法：燈板側', '擺法：講台側'];
let id = null, opt = 1, x = 0, own = false;
const send = (m) => parent.postMessage(m, '*');
function report() {
  const code = opt + (x ? '-' + ('00000' + x.toString(36)).slice(-5) : '');
  send({ type: 'set-change', id, code, opt, moved: x > 0, lines: [NAMES[opt], '電視：離 LED ' + (2.5 + x / 10).toFixed(1) + ' 公尺，正中間，朝觀眾', '鏡頭：架在電視上面，跟著電視走', ...(own ? ['自備道具：離 LED 2 公尺'] : [])] });
  app.querySelector('p').textContent = id + ' ' + code;
}
if (window.EMBED) {
  app.innerHTML = '<p>等著打開</p>' + [1, 2, 3].map((n) => '<button style="min-height:44px;margin:4px" data-o="' + n + '">擺法' + n + '</button>').join('') + '<button style="min-height:44px;margin:4px" id="move">往後移</button><button style="min-height:44px;margin:4px" id="own">加自備道具</button>';
  app.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || !id) return;
    if (b.id === 'move') x += 1; else if (b.id === 'own') own = true; else { opt = Number(b.dataset.o); x = 0; }
    report();
  };
  addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'set-open') return;
    if (e.data.id === 'cross-6') return send({ type: 'set-missing', id: e.data.id });
    id = e.data.id;
    const m = /^([1-3])(?:-([0-9a-z]{5}))?$/.exec(e.data.code || '');
    opt = m ? Number(m[1]) : 1;
    x = m && m[2] ? parseInt(m[2], 36) : 0;
    report();
  });
  send({ type: 'set-ready' });
} else app.textContent = '已帶入 ' + JSON.stringify(window.PICKED || null) + ' ' + JSON.stringify(window.WORKS || null) + ' ' + location.hash;
</script></body></html>`;
