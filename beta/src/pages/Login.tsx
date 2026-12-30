// 登入：同一個網址，登入後依身分進到不同畫面（Home.tsx）。
import { useState } from 'preact/hooks';
import type { LoginResult } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { Eyebrow, Logo, ThemeTag, pad2 } from '../ui/common.tsx';
import { Intro, shouldPlayIntro } from '../ui/Intro.tsx';
import { PayoutTable } from '../ui/Payout.tsx';
import { Sparkle, WinBar } from '../ui/y2k.tsx';

export function Login({ onLogin, notice }: { onLogin: (token: string) => void; notice: string | null }) {
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);
  const [intro, setIntro] = useState(() => !notice && shouldPlayIntro());

  async function submit(e: Event) {
    e.preventDefault();
    if (!value.trim() || !password.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await rpc<LoginResult>('lab_login', { name: value, password });
      onLogin(res.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class={`login-page${intro ? ' login-waiting' : ' login-ready'}`}>
      {intro && <Intro onDone={() => setIntro(false)} />}
      <Sparkle class="deco-spark d1" size={46} color="#fff" />
      <Sparkle class="deco-spark d2" size={20} color="#000" />
      <Sparkle class="deco-spark d3" size={28} color="#fff" />
      <div class="login-inner" inert={intro || undefined}>
      <header class="login-head">
        <Logo tone="white" size={48} />
        <ThemeTag />
        <Eyebrow>Next D · 期末提報 PitchMarket</Eyebrow>
        <h1 class="login-title">
          <span class="display">PitchMarket</span>
        </h1>
        <p class="login-lead">用 100 萬，投你看好的組</p>
      </header>
      <form class="card login-card" onSubmit={submit}>
        <WinBar title="LOGIN.EXE" />
        <label for="name" class="field-label">
          你的姓名
        </label>
        <input
          id="name"
          class="text-input"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          placeholder="王小明"
          autocomplete="username"
          autoFocus={!intro}
          maxLength={40}
        />
        <label for="password" class="field-label">
          密碼
        </label>
        <input
          id="password"
          class="text-input"
          type="password"
          value={password}
          onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
          placeholder="生日四碼，如 0403"
          autocomplete="current-password"
          maxLength={40}
        />
        <p class="login-hint">學生：生日四碼｜業師、來賓：自己的姓名＋TNDA</p>
        {error && (
          <p class="form-error" role="alert">
            {error}
          </p>
        )}
        <button class="btn btn-solid btn-block btn-lg" type="submit" disabled={busy || !value.trim() || !password.trim()}>
          {busy ? '登入中…' : '進入'}
        </button>
      </form>
      <ol class="rules">
        {[
          '每場 100 萬，只能投別組',
          '沒有上限，可以 all in',
          '沒投完的錢，從自己組扣',
          '最後 5 分鐘暗盤，金額隱藏',
        ].map((t, i) => (
          <li key={t}>
            <span class="rule-num">{pad2(i + 1)}</span>
            {t}
          </li>
        ))}
      </ol>
      <PayoutTable />
      </div>
    </div>
  );
}
