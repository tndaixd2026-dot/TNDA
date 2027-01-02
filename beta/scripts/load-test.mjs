// 壓力測試：模擬活動現場 40～50 人同時在線（學生、業師、來賓、後台、大螢幕），照網頁真正的節奏查詢和按按鈕，
// 最後核對分數、投資、互評有沒有掉或被改。只用 Node 內建功能，不用安裝套件。
//
//   BASE=http://localhost:8787 ADMIN_PW=admin node scripts/load-test.mjs
//   BASE=https://xxxx.supabase.co API_KEY=sb_publishable_… ADMIN_PW=… USERS=50 SECONDS=60 node scripts/load-test.mjs
//
// 參數（環境變數）：BASE 網址、ADMIN_PW 後台密碼、USERS 人數（預設 50）、SECONDS 主要階段秒數（預設 60）、
//   API_KEY（連 Supabase 才需要）、STUDENT_PW 學生密碼（預設 0101，測試版的假名單）、KEEP=1 測完不還原情境。
// 注意：會先切到「提報現場」情境（清掉測試版現有的投資、分數、互評）。不是測試版（test_mode）就拒絕執行。

const env = process.env;
const BASE = (env.BASE ?? 'http://localhost:8787').replace(/\/+$/, '');
const ADMIN_PW = env.ADMIN_PW ?? 'admin';
const USERS = Math.max(12, Number(env.USERS ?? 50));
const SECONDS = Math.max(5, Number(env.SECONDS ?? 60));
const API_KEY = env.API_KEY ?? '';
const STUDENT_PW = env.STUDENT_PW ?? '0101';
const MAN = 10_000;
const BUDGET = 1_000_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);
const between = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[rnd(a.length)];

// ---------- 呼叫與統計 ----------

/** 階段：main 平常、peak 同一秒一起按、close 封盤前後 */
let stage = 'main';
const stats = new Map();
function note(fn, ms, bytes, kind, detail) {
  const key = `${stage}|${fn}`;
  let s = stats.get(key);
  if (!s) stats.set(key, (s = { stage, fn, ms: [], bytes: 0, failed: 0, refused: new Map(), details: new Map() }));
  s.ms.push(ms);
  s.bytes += bytes;
  if (kind === 'failed') {
    s.failed++;
    s.details.set(detail, (s.details.get(detail) ?? 0) + 1);
  } else if (kind === 'refused') s.refused.set(detail, (s.refused.get(detail) ?? 0) + 1);
}

class CallError extends Error {}

/** 呼叫一次。伺服器錯誤、逾時、斷線丟 CallError；規則擋下（餘額不足、已封盤…）照樣回傳 {error} */
async function call(ip, fn, args = {}, timeout = 10_000) {
  const t0 = performance.now();
  let bytes = 0;
  try {
    const res = await fetch(`${BASE}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // 每個模擬的人帶不同的 IP（只有本機伺服器會採用；Supabase 會換成真正的來源）
        'x-forwarded-for': ip,
        ...(API_KEY ? { apikey: API_KEY } : {}),
        ...(API_KEY.startsWith('eyJ') ? { authorization: `Bearer ${API_KEY}` } : {}),
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    bytes = Buffer.byteLength(text);
    const ms = performance.now() - t0;
    if (!res.ok) {
      const detail = `HTTP ${res.status} ${text.slice(0, 120)}`;
      note(fn, ms, bytes, 'failed', detail);
      throw new CallError(detail);
    }
    const data = JSON.parse(text);
    if (data && typeof data.error === 'string') note(fn, ms, bytes, 'refused', data.error);
    else note(fn, ms, bytes, 'ok');
    return data;
  } catch (err) {
    if (err instanceof CallError) throw err;
    const detail = err?.name === 'TimeoutError' ? `逾時 ${timeout / 1000} 秒` : `連線失敗 ${err?.cause?.code ?? err?.message}`;
    note(fn, performance.now() - t0, bytes, 'failed', detail);
    throw new CallError(detail);
  }
}
/** 準備和核對用：不能失敗 */
async function must(fn, args, ip = '10.9.9.9') {
  const r = await call(ip, fn, args, 30_000);
  if (r?.error) throw new Error(`${fn}：${r.message}（${r.error}）`);
  return r;
}

// ---------- 模擬的人 ----------

let running = true;
/** 每隔一段時間做一次，直到測試結束；一次失敗不影響下一次（網頁也是這樣） */
async function every(ms, job, first = Math.random()) {
  await sleep(first * (typeof ms === 'function' ? ms() : ms));
  while (running) {
    try {
      await job();
    } catch (err) {
      if (!(err instanceof CallError)) throw err;
    }
    await sleep(typeof ms === 'function' ? ms() : ms);
  }
}

const phaseKey = (s) => `${s.active}|${['wed', 'thu'].map((c) => `${s.courses[c].phase}:${s.courses[c].darkEndsAt}:${s.courses[c].closedAt}:${s.courses[c].revealed}`).join('|')}`;

/** 和 src/api.ts 的 useLive 一樣：帶版本號查公開狀態，盤況變了就重抓自己的資料 */
function live(p, intervalMs) {
  let version = null;
  let key = '';
  let hist = { wed: 0, thu: 0 };
  return every(intervalMs, async () => {
    const s = await call(p.ip, 'lab_state', { since: version }, 5000);
    if (s.unchanged) return;
    if (version !== null && s.version < version) p.problems.push(`公開狀態的版本倒退：${version} → ${s.version}`);
    const changed = phaseKey(s) !== key;
    key = phaseKey(s);
    p.pub = s;
    if (p.token && changed) void refreshMe(p);
    if (p.history) {
      const h = await call(p.ip, 'lab_history', { after_wed: changed ? 0 : hist.wed, after_thu: changed ? 0 : hist.thu }, 5000);
      hist = { wed: h.wed.at(-1)?.id ?? hist.wed, thu: h.thu.at(-1)?.id ?? hist.thu };
      // 下面那排小人物（src/ui/Crowd.tsx）
      if (['open', 'dark'].includes(s.courses[s.active].phase)) {
        const { people } = await call(p.ip, 'lab_crowd', { course: s.active, seen: p.seen ?? 0 }, 5000);
        p.seen = Math.max(0, ...people.map((x) => x.n));
        p.crowd = Math.max(p.crowd ?? 0, people.length);
        if (people.some((x) => 'name' in x || (s.courses[s.active].phase === 'dark' && 'group' in x))) p.problems.push('小人物帶了不該有的資料');
      }
    }
    version = s.version;
  });
}
async function refreshMe(p) {
  try {
    const m = await call(p.ip, 'lab_me', { token: p.token });
    if (m.error) p.problems.push(`lab_me：${m.message}`);
  } catch {
    // 下一次會補上
  }
}

/** 隨機改一組的投資；同一個人一次只送一筆（網頁也是） */
async function investOnce(p) {
  if (p.investing || !p.groups.length) return;
  p.investing = true;
  try {
    const grp = pick(p.groups);
    const others = Object.entries(p.alloc).reduce((a, [g, v]) => a + (g === grp ? 0 : v), 0);
    // 偶爾故意超過餘額，看資料庫有沒有擋
    const amount = Math.random() < 0.05 ? BUDGET + MAN : rnd(Math.min(40, (BUDGET - others) / MAN) + 1) * MAN;
    const r = await call(p.ip, 'lab_invest', { token: p.token, course: p.course, grp, amount });
    if (!r.error) {
      p.alloc = r.courses[p.course].alloc;
      p.invests++;
      if (r.courses[p.course].invested > BUDGET) p.problems.push(`投資總額超過 100 萬：${r.courses[p.course].invested}`);
    } else if (!['over_budget', 'closed'].includes(r.error)) p.problems.push(`下單被擋：${r.message}`);
  } catch (err) {
    // 逾時、斷線：不知道有沒有進去，核對時以資料庫為準
    p.unsure = true;
    throw err;
  } finally {
    p.investing = false;
  }
}

/** 業師頁每 10 秒重抓一次：分數，和這是第幾輪評分（彩排或正式） */
async function judgeOnce(p) {
  const s = await call(p.ip, 'lab_judge', { token: p.token });
  if (!s.error) p.round = s.round;
}

/** 業師按一個分數；同一位業師一次送一筆（和 src/save-queue.ts 一樣），連不上就重送同一筆（帶著原本按下去的時間） */
async function scoreOnce(p) {
  if (p.scoring) return;
  p.scoring = true;
  try {
    const grp = pick(p.order);
    const item = pick(['creative', 'visual', 'experience']);
    const value = Math.random() < 0.03 ? null : pick([95, 85, 75, 65, 50, rnd(101)]);
    const args = { token: p.token, course: 'wed', grp, item, value, at: Date.now() + p.skew, round: p.round };
    for (let i = 0; i < 5; i++) {
      try {
        const r = await call(p.ip, 'lab_judge_save', args);
        if (r.error === 'locked') p.locked++;
        else if (r.error) p.problems.push(`存分數被擋：${r.message}`);
        // 每一格都是同一台裝置照順序按的，不會比資料庫的舊
        else if (r.stale) p.problems.push(`存分數被當成舊的：${grp} ${item}`);
        else {
          p.saves++;
          p.last.set(`${grp}|${item}`, value);
          if (r.score[item] !== value) p.problems.push(`回應的分數不對：${grp} ${item}`);
        }
        return;
      } catch (err) {
        if (!(err instanceof CallError)) throw err;
        await sleep(1000);
      }
    }
    p.problems.push(`重送 5 次還是存不進去：${grp} ${item}`);
  } finally {
    p.scoring = false;
  }
}

const NOTES = ['討論時很會整理大家的想法', '做事很快，會準時給', '願意陪大家測試到很晚', '點子很多，後來都有補回來'];
function peerForm(p, c, done) {
  const form = { scores: {}, notes: {}, role: done || Math.random() < 0.5 ? `${p.name} 負責程式和測試 ${rnd(1000)}` : '', thanks: done ? `謝謝大家 ${rnd(1000)}` : '' };
  for (const m of c.members) {
    form.scores[m.name] = [0, 1, 2].map(() => (done || Math.random() < 0.7 ? 1 + rnd(5) : null));
    if (!m.self) form.notes[m.name] = done || Math.random() < 0.5 ? pick(NOTES) : '';
  }
  return form;
}
async function draftOnce(p) {
  const c = pick(p.peer);
  if (c.sending) return;
  c.sending = true;
  try {
    const r = await call(p.ip, 'lab_peer_draft', { token: p.token, course: c.course, form: peerForm(p, c, false), base: c.base });
    if (r.error) p.problems.push(`存草稿被擋：${r.message}`);
    // 每人只有一台裝置，不會有衝突；連線中斷過的例外（不知道上一筆有沒有進去），改用伺服器的樣子
    else if (r.conflict) {
      if (!c.unsure) p.problems.push('只有一台裝置，草稿卻說有衝突');
      seen(c, r.state);
    } else c.base = r.draftAt;
    c.unsure = false;
  } catch (err) {
    c.unsure = true;
    throw err;
  } finally {
    c.sending = false;
  }
}
/** 記下這台看過的最新版本（草稿或送出的時間），下次存草稿時當成 base */
function seen(c, state) {
  const s = state.courses.find((x) => x.course === c.course);
  c.base = Math.max(s.draftAt ?? 0, s.submittedAt ?? 0);
}
async function submitOnce(p) {
  const c = p.peer[0];
  while (c.sending) await sleep(5); // 和網頁一樣：草稿還在路上就等它回來再送
  c.sending = true;
  try {
    const form = peerForm(p, c, true);
    const r = await call(p.ip, 'lab_peer_submit', { token: p.token, course: c.course, form });
    if (r.error) p.problems.push(`送出互評被擋：${r.message}`);
    else {
      p.submitted = { course: c.course, form };
      seen(c, r);
    }
  } catch (err) {
    c.unsure = true;
    throw err;
  } finally {
    c.sending = false;
  }
}

// ---------- 開始 ----------

async function login(name, password, ip) {
  for (let i = 0; i < 3; i++) {
    const r = await call(ip, 'lab_login', { name, password }, 30_000);
    if (!r.error) return r;
    // 密碼錯就停：再試會把帳號鎖住（連錯 5 次鎖 1 分鐘）
    if (r.error !== 'locked') throw new Error(`「${name}」登入失敗：${r.message}`);
    console.log(`「${name}」被鎖住，等 1 分鐘再試`);
    await sleep(61_000);
  }
  throw new Error(`「${name}」一直被鎖住`);
}
const chunk = async (list, size, job) => {
  for (let i = 0; i < list.length; i += size) await Promise.all(list.slice(i, i + size).map(job));
};

console.log(`連到 ${BASE}，${USERS} 人、${SECONDS} 秒`);
const first = await must('lab_state', {});
if (!first.event?.test) {
  console.error('這不是測試版（test_mode 沒有開），為了不動到正式資料，不執行');
  process.exit(2);
}
await must('lab_admin_test_scene', { pw: ADMIN_PW, scene: 'live' });
// 兩場都開盤，讓只修週四的學生也能下單
const overview = await must('lab_admin_phase', { pw: ADMIN_PW, course: 'thu', action: 'open' });
const order = overview.courses.wed.order;

const mentors = overview.accounts.filter((a) => a.role === 'mentor' && /^業師[A-Z]$/.test(a.name)).slice(0, 7);
const wedStudents = overview.roster.filter((r) => r.course === 'wed').map((r) => r.name);
const allStudents = [...new Set([...wedStudents, ...overview.roster.map((r) => r.name)])];
// 50 人 ≈ 33 學生、8 來賓、7 業師、後台、大螢幕；假名單只有 38 位學生，再多就用來賓補
const rest = USERS - 2 - mentors.length;
const nStudents = Math.min(allStudents.length, Math.round(rest * 0.8));
const nGuests = rest - nStudents;

let n = 0;
const person = (role, name, password) => {
  n++;
  return {
    role, name, password, ip: `10.${1 + (n >> 8)}.${n & 255}.7`, token: null, pub: null, problems: [], course: 'wed', alloc: {}, invests: 0, unsure: false,
    groups: [], order, last: new Map(), saves: 0, locked: 0, peer: [], submitted: null, round: 0,
    // 每台裝置的時鐘都差一點（網頁會先和伺服器對時，剩下不到半秒）
    skew: rnd(400) - 200,
  };
};
// 來賓帳號要先建好（正式的也是助教先建）：壓測完會刪掉
const guests = Array.from({ length: nGuests }, (_, i) => ({ name: `壓測來賓${String(i + 1).padStart(2, '0')}`, role: 'guest', password: String(5000 + i) }));
if (guests.length) await must('lab_admin_account_save', { pw: ADMIN_PW, entries: guests, apply: true });
const people = [
  ...allStudents.slice(0, nStudents).map((name) => person('student', name, STUDENT_PW)),
  ...mentors.map((m) => person('mentor', m.name, m.pin)),
  ...guests.map((g) => person('guest', g.name, g.password)),
];
await chunk(people, 10, async (p) => {
  const r = await login(p.name, p.password, p.ip);
  p.token = r.token;
  // 只修週四的學生投週四，其他人投週三
  p.course = r.me.courses.wed ? 'wed' : 'thu';
  const mine = r.me.courses[p.course];
  p.alloc = mine.alloc;
  p.groups = overview.courses[p.course].order.filter((g) => g !== mine.group);
  if (p.role === 'student') {
    const s = await call(p.ip, 'lab_peer', { token: p.token });
    p.peer = s.courses;
    for (const c of p.peer) seen(c, s);
  }
  if (p.role === 'mentor') await judgeOnce(p);
});
const students = people.filter((p) => p.role === 'student');
const judges = people.filter((p) => p.role === 'mentor');
const investors = people.filter((p) => p.groups.length > 0);
// LED 牆和兩台電視
const screens = [1, 2, 3].map((n) => ({ ...person(`screen${n}`, `大螢幕 ${n}`, ''), history: true }));
console.log(`學生 ${students.length}、業師 ${judges.length}、來賓 ${nGuests}、後台 1、大螢幕 ${screens.length}；都登入了`);
stats.clear();

const t0 = Date.now();
const loops = [];
for (const p of people) {
  loops.push(live(p, 2000), every(15_000, () => refreshMe(p)));
  if (p.role === 'mentor') {
    loops.push(
      every(() => between(1000, 2000), () => scoreOnce(p)),
      every(10_000, () => judgeOnce(p)),
      every(() => between(8000, 20_000), () => call(p.ip, 'lab_judge_group', { token: p.token, course: 'wed', grp: pick(order) })),
      every(() => between(10_000, 20_000), () => investOnce(p)),
    );
  } else {
    if (p.groups.length) loops.push(every(() => between(3000, 8000), () => investOnce(p)));
    // 三分之一的學生同時在補互評
    if (p.peer.length && Math.random() < 0.34) loops.push(every(() => between(2000, 5000), () => draftOnce(p)));
  }
}
const admin = person('admin', '後台', '');
loops.push(
  ...screens.map((p) => live(p, 700)),
  live(admin, 2000),
  every(3000, () => call(admin.ip, 'lab_admin_overview', { pw: ADMIN_PW })),
  every(3000, () => call(admin.ip, 'lab_admin_scoring', { pw: ADMIN_PW })),
  every(20_000, () => call(admin.ip, 'lab_admin_peer', { pw: ADMIN_PW })),
);
const background = Promise.all(loops);
background.catch((err) => {
  console.error(err);
  process.exit(1);
});

for (let left = SECONDS; left > 0; left -= 10) {
  await sleep(Math.min(left, 10) * 1000);
  const total = [...stats.values()].reduce((a, s) => a + s.ms.length, 0);
  const bad = [...stats.values()].reduce((a, s) => a + s.failed, 0);
  console.log(`  ${Math.round((Date.now() - t0) / 1000)} 秒：${total} 次呼叫、${bad} 次失敗`);
}
const mainMs = Date.now() - t0;

// 尖峰：同一瞬間所有人一起按（下單、評分、送出互評），連續三次
stage = 'peak';
const swallow = (job) => job.catch((err) => { if (!(err instanceof CallError)) throw err; });
for (let i = 0; i < 3; i++) {
  await Promise.all([
    ...investors.map((p) => swallow(investOnce(p))),
    ...judges.map((p) => scoreOnce(p)),
    ...students.filter((p) => p.peer.length).map((p) => swallow(submitOnce(p))),
    ...people.map((p) => refreshMe(p)),
    swallow(call(admin.ip, 'lab_admin_scoring', { pw: ADMIN_PW })),
    swallow(call(admin.ip, 'lab_admin_overview', { pw: ADMIN_PW })),
  ]);
  await sleep(300);
}

// 封盤：大家還在按的時候封盤，之後業師繼續狂按 3 秒
stage = 'close';
const mash = Promise.all(judges.map(async (p) => {
  const until = Date.now() + 3500;
  while (Date.now() < until) {
    await scoreOnce(p);
    await sleep(between(20, 120));
  }
}));
await sleep(500);
await must('lab_admin_phase', { pw: ADMIN_PW, course: 'wed', action: 'close' });
const atClose = await must('lab_admin_scoring', { pw: ADMIN_PW });
await mash;
running = false;
await background;

// ---------- 核對 ----------

const problems = [...people, ...screens].flatMap((p) => p.problems.map((x) => `${p.name}：${x}`));
const checks = [];
const check = (name, bad) => {
  checks.push(`${bad.length ? '✗' : '✓'} ${name}${bad.length ? `：${bad.length} 個不對` : ''}`);
  problems.push(...bad.slice(0, 20));
};
stage = 'verify';
const onScreen = investors.filter((p) => p.course === 'wed').length;
check(`這一場的 ${onScreen} 位投資人都站在大螢幕下面`, screens.filter((p) => (p.crowd ?? 0) < onScreen).map((p) => `${p.name} 只有 ${p.crowd ?? 0} 位`));
const after = await must('lab_admin_scoring', { pw: ADMIN_PW });
check('封盤後沒有任何分數被改', JSON.stringify(after.courses.wed.groups) === JSON.stringify(atClose.courses.wed.groups) ? [] : ['封盤前後的分數不同']);
check(
  `業師最後按的分數都存進去了（${judges.reduce((a, p) => a + p.last.size, 0)} 格、共按 ${judges.reduce((a, p) => a + p.saves, 0)} 次）`,
  judges.flatMap((p) => [...p.last].flatMap(([k, v]) => {
    const [grp, item] = k.split('|');
    const got = after.courses.wed.groups.find((g) => g.group === grp)?.cells[p.name]?.[item] ?? null;
    return got === v ? [] : [`${p.name} ${grp} ${item}：最後按 ${v}，資料庫是 ${got}`];
  })),
);
check(`封盤後業師按的都被擋下（${judges.reduce((a, p) => a + p.locked, 0)} 次）`, judges.filter((p) => p.locked === 0).map((p) => `${p.name} 封盤後沒有被擋`));
const wallets = [];
await chunk(investors, 10, async (p) => wallets.push([p, (await must('lab_me', { token: p.token }, p.ip)).courses[p.course]]));
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
check(`每個人投資總額不超過 100 萬（${wallets.length} 人）`, wallets.filter(([, w]) => w.invested > BUDGET || Object.values(w.alloc).reduce((a, b) => a + b, 0) !== w.invested).map(([p, w]) => `${p.name} 投了 ${w.invested}`));
check(
  `投資和最後一次成功的回應相同（共下單 ${investors.reduce((a, p) => a + p.invests, 0)} 次）`,
  wallets.filter(([p, w]) => !p.unsure && !same(p.alloc, w.alloc)).map(([p, w]) => `${p.name}：手機上 ${JSON.stringify(p.alloc)}，資料庫 ${JSON.stringify(w.alloc)}`),
);
const senders = students.filter((p) => p.submitted);
const wrongPeer = [];
await chunk(senders, 10, async (p) => {
  const c = (await must('lab_peer', { token: p.token }, p.ip)).courses.find((x) => x.course === p.submitted.course);
  const { scores, notes, role, thanks } = p.submitted.form;
  const s = c.submitted;
  if (!s || s.role !== role || s.thanks !== thanks || !same(s.scores, scores) || !same(s.notes, notes)) wrongPeer.push(`${p.name} 的互評和送出的不同`);
});
check(`送出的互評都完整存進去了（${senders.length} 人）`, wrongPeer);
// 大家按登出：這台的登入馬上失效
const still = [];
await chunk(people, 10, async (p) => {
  await must('lab_logout', { token: p.token }, p.ip);
  if ((await call(p.ip, 'lab_me', { token: p.token })).error !== 'bad_session') still.push(`${p.name} 登出後還能用`);
});
check(`登出後憑證馬上失效（${people.length} 人）`, still);
const failed = [...stats.values()].filter((s) => s.failed > 0);
check('沒有伺服器錯誤、逾時、斷線', failed.flatMap((s) => [...s.details].map(([d, k]) => `${s.fn}（${s.stage}）${k} 次：${d}`)));

// ---------- 結果 ----------

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)];
const NAMES = { main: `平常（${Math.round(mainMs / 1000)} 秒）`, peak: '尖峰：同一瞬間所有人一起按 ×3', close: '封盤前後（業師狂按）' };
for (const st of ['main', 'peak', 'close']) {
  const rows = [...stats.values()].filter((s) => s.stage === st).sort((a, b) => b.ms.length - a.ms.length);
  if (!rows.length) continue;
  const calls = rows.reduce((a, s) => a + s.ms.length, 0);
  const kb = rows.reduce((a, s) => a + s.bytes, 0) / 1024;
  console.log(`\n${NAMES[st]}：${calls} 次呼叫${st === 'main' ? `、每秒 ${(calls / (mainMs / 1000)).toFixed(1)} 次、每秒 ${(kb / (mainMs / 1000)).toFixed(0)} KB` : ''}`);
  const line = (c) => `  ${c[0].padEnd(22)}${c.slice(1).map((x) => String(x).padStart(8)).join('')}`;
  console.log(line(['call', 'count', 'failed', 'p50', 'p95', 'p99', 'max', 'KB']) + '   規則擋下');
  for (const s of rows) {
    const m = s.ms.slice().sort((a, b) => a - b);
    console.log(
      line([s.fn, m.length, s.failed, ...[0.5, 0.95, 0.99].map((q) => pct(m, q).toFixed(0)), m.at(-1).toFixed(0), (s.bytes / m.length / 1024).toFixed(1)]) +
        `   ${[...s.refused].map(([k, v]) => `${k}×${v}`).join(' ')}`,
    );
  }
}
console.log(`\n核對\n  ${checks.join('\n  ')}`);

if (env.KEEP !== '1') {
  await must('lab_admin_test_scene', { pw: ADMIN_PW, scene: 'live' });
  for (const p of people) if (p.role === 'guest') await must('lab_admin_account_delete', { pw: ADMIN_PW, name: p.name });
  console.log('已還原成「提報現場」情境，並刪掉壓測用的來賓');
}
if (problems.length) {
  console.log(`\n有問題：\n  ${problems.slice(0, 40).join('\n  ')}`);
  process.exit(1);
}
console.log('\n全部通過');
process.exit(0);
