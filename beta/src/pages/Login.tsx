// 登入：同一個網址，登入後依身分進到不同畫面（Home.tsx）。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { LoginResult, PublicState } from '../../shared/types.ts';
import { adminGet, adminSet, ApiError, rpc } from '../api.ts';
import { Logo, pad2 } from '../ui/common.tsx';
import { Intro, shouldPlayIntro } from '../ui/Intro.tsx';
import { PayoutTable } from '../ui/Payout.tsx';
import { PeerIcon } from '../ui/peer/icons.tsx';
import { Sparkle } from '../ui/y2k.tsx';
import shot2d from '../assets/preview-2d.webp';
import shot3d from '../assets/preview-3d.webp';
import { HAS_PREVIEW } from './Preview.tsx';

/** 網路上的測試版，業師的密碼在後台改過了，不能寫在這裡：按了只填名字，密碼自己打。本機和預覽版還是種子裡的那一組 */
const MENTOR_ASKS = import.meta.env.MODE === 'production';

/** 測試版的假帳號（supabase/test-seed.sql）：全部是編的，只有測試版會顯示。後台密碼不要放進來 */
const TEST_ACCOUNTS: readonly { name: string; password: string | null; who: string }[] = [
  { name: '王小明', password: '0101', who: '學生・兩堂' },
  { name: '許家豪', password: '0101', who: '學生・週三' },
  { name: '徐子軒', password: '0101', who: '學生・週四' },
  { name: '業師A', password: MENTOR_ASKS ? null : '1001', who: '業師・週三' },
  { name: '業師D', password: MENTOR_ASKS ? null : '1004', who: '業師・週四' },
  { name: '巴菲特', password: '4001', who: '來賓的暱稱' },
];

const PASSWORD_HINTS = [
  { who: '學生', hint: '帳號打本名，密碼是生日四碼，例如 0926' },
  { who: '業師、老師、助理', hint: '名牌背面的 4 碼' },
  { who: '來賓', hint: '用名牌上的名字和背面 4 碼' },
];

const RULES = ['每場 100 萬，只能投別組', '沒有上限，可以 all in', '沒投完的錢，從自己組扣', '最後 5 分鐘暗盤，金額隱藏'];

/** 後台帳號：憑證只留在這個分頁，然後到助教後台 */
function enterAdmin(token: string) {
  adminSet(token);
  if (adminGet() !== token) {
    rpc('lab_logout', { token }).catch(() => undefined);
    throw new Error('這個瀏覽器不能記住登入，請換一個瀏覽器');
  }
  // 取代這一頁：不然登出後按「上一頁」，會回到還填著名字和密碼的登入頁
  if (import.meta.env.MODE !== 'demo') return location.replace('./admin/');
  // 示範版的沙盒不能換頁，用連結的方式才接得到（見 demo/shims.ts）
  const link = document.createElement('a');
  link.href = './admin/';
  document.body.append(link);
  link.click();
  link.remove();
}

/** 有滑鼠的裝置才自動把游標放進姓名；手機會跳出鍵盤擋住畫面 */
function finePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
}

/** 是不是測試版（問到有答案為止） */
function useTestMode(): boolean {
  const [test, setTest] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () =>
      rpc<PublicState>('lab_state').then(
        (s) => !stopped && setTest(s.event?.test === true),
        () => {
          if (!stopped) timer = setTimeout(ask, 3000);
        },
      );
    void ask();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return test;
}

export function Login({ onLogin, notice }: { onLogin: (token: string) => void; notice: string | null }) {
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  /** 登入中的帳號：表單是 'form'，測試帳號是名字 */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(notice);
  /** 後台帳號被鎖住：給一個連結到備用密碼 */
  const [backup, setBackup] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [intro, setIntro] = useState(() => !notice && shouldPlayIntro());
  const pwRef = useRef<HTMLInputElement>(null);
  const errRef = useRef<HTMLParagraphElement>(null);
  // 手機鍵盤打開時畫面很矮：錯誤訊息捲到看得見
  useEffect(() => {
    if (error) errRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const nameRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // 動畫播完或跳過之後：焦點到姓名欄；手機到標題，免得鍵盤自己跳出來
  const played = useRef(intro);
  useLayoutEffect(() => {
    if (intro || !played.current) return;
    (finePointer() ? nameRef : titleRef).current?.focus({ preventScroll: true });
  }, [intro]);
  const test = useTestMode();

  async function login(who: string, name: string, pw: string, fail: (msg: string) => void) {
    if (busy) return;
    setBusy(who);
    setError(null);
    setTestError(null);
    setBackup(false);
    try {
      const res = await rpc<LoginResult>('lab_login', { name, password: pw });
      if (res.me.role === 'admin') enterAdmin(res.token);
      else onLogin(res.token);
    } catch (err) {
      fail((err as Error).message);
      setBackup(err instanceof ApiError && err.code === 'admin_locked');
      setBusy(null);
    }
  }

  function pick(name: string, pw: string | null) {
    if (pw !== null) return void login(name, name, pw, setTestError);
    setTestError(null);
    setError(null);
    setValue(name);
    setPassword('');
    pwRef.current?.focus();
  }

  function submit(e: Event) {
    e.preventDefault();
    if (!value.trim() || !password.trim()) return;
    void login('form', value, password, (msg) => {
      setError(msg);
      pwRef.current?.select();
    });
  }

  return (
    <div class={`login-page login-all${intro ? ' login-waiting' : ' login-ready'}`}>
      {intro && <Intro onDone={() => setIntro(false)} />}
      <Sparkle class="deco-spark d1" size={46} color="#fff" />
      <Sparkle class="deco-spark d2" size={20} color="#000" />
      <main class="login-inner" inert={intro || undefined}>
        <header class="login-head">
          <Logo tone="black" size={34} />
          <h1 ref={titleRef} tabIndex={-1}>
            這個殼以！
          </h1>
          <p>115-1 期末提報</p>
        </header>

        <div class="login-main">
          {test && (
            <section class="login-test" aria-labelledby="login-test-title">
              <h2 id="login-test-title">測試帳號</h2>
              <p>點一下直接登入，名字和資料都是假的{MENTOR_ASKS && '。業師要再打密碼'}</p>
              <div class="login-test-grid">
                {TEST_ACCOUNTS.map((a) => (
                  <button key={a.name} type="button" disabled={busy !== null} onClick={() => pick(a.name, a.password)}>
                    <strong>{a.name}</strong>
                    <span>{busy === a.name ? '登入中…' : a.who}</span>
                  </button>
                ))}
              </div>
              {/* 重播要重新載入網頁：開場動畫只在一進來時播 */}
              <a class="login-replay" href="./?intro=1">
                重播開場動畫
              </a>
              {testError && (
                <p class="login-test-error" role="alert">
                  {testError}
                </p>
              )}
            </section>
          )}

          <form class="login-box" onSubmit={submit}>
            <label for="name">
              帳號 <small>本名或名牌上的名字</small>
            </label>
            <input
              id="name"
              ref={nameRef}
              class="login-input"
              value={value}
              onInput={(e) => setValue((e.target as HTMLInputElement).value)}
              autocomplete="username"
              autocapitalize="none"
              spellcheck={false}
              autoFocus={!intro && finePointer()}
              maxLength={40}
            />
            <label for="password">密碼</label>
            <div class="login-pw">
              <input
                id="password"
                ref={pwRef}
                class="login-input"
                type={show ? 'text' : 'password'}
                value={password}
                onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                autocomplete="current-password"
                inputMode="numeric"
                autocapitalize="none"
                spellcheck={false}
                aria-describedby="login-hints"
                maxLength={40}
              />
              <button type="button" aria-label="顯示輸入的字" aria-pressed={show} onClick={() => setShow(!show)}>
                <PeerIcon name={show ? 'eyeOff' : 'eye'} />
              </button>
            </div>
            {/* 緊接在密碼下面：手機鍵盤打開時才看得到 */}
            {error && (
              <p class="login-error" role="alert" ref={errRef}>
                {error}
                {backup && <a href="./admin/#backup">用備用密碼進後台</a>}
              </p>
            )}
            <dl class="login-hints" id="login-hints">
              {PASSWORD_HINTS.map((h) => (
                <div key={h.who}>
                  <dt>{h.who}</dt>
                  <dd>{h.hint}</dd>
                </div>
              ))}
            </dl>
            <button class="login-go" type="submit" disabled={busy !== null || !value.trim() || !password.trim()}>
              {busy === 'form' ? (
                '登入中…'
              ) : (
                <>
                  進入
                  <PeerIcon name="arrow" size={20} />
                </>
              )}
            </button>
          </form>

          {HAS_PREVIEW && (
            <section class="login-view" aria-labelledby="login-view-title">
              <h2 id="login-view-title">
                現場模擬圖 <small>不用登入</small>
              </h2>
              <div class="login-view-grid">
                <a href="#3d">
                  <img src={shot3d} alt="" width={540} height={360} decoding="async" />
                  <span>
                    3D 現場
                    <PeerIcon name="arrow" size={20} />
                  </span>
                </a>
                <a href="#2d">
                  <img src={shot2d} alt="" width={540} height={360} decoding="async" />
                  <span>
                    2D 道具圖
                    <PeerIcon name="arrow" size={20} />
                  </span>
                </a>
              </div>
            </section>
          )}

          <div class="login-foot">
            <details class="login-how">
              <summary>
                投資怎麼玩
                <PeerIcon name="down" size={20} />
              </summary>
              <ol class="login-rules">
                {RULES.map((t, i) => (
                  <li key={t}>
                    <span class="rule-num">{pad2(i + 1)}</span>
                    {t}
                  </li>
                ))}
              </ol>
              <PayoutTable />
            </details>
          </div>
        </div>
      </main>
    </div>
  );
}
