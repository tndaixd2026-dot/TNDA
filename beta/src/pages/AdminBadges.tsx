// 管理員：名牌帳號（事前準備）。業師、老師、助理、來賓的名字和 4 碼密碼印在名牌背面，一張名牌一個帳號。
import { useState } from 'preact/hooks';
import { BADGE_ROLES, STUDENT_BACK, badgesCsv, freeGuestNames, parseBadges, type BadgeRole } from '../../shared/badges.ts';
import { ROLE_LABEL, type AdminAccount } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { Card } from '../ui/common.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { PrepTitle, downloadBlob } from './AdminPrep.tsx';
import { refreshOverview } from './AdminScores.tsx';

interface SaveResult {
  ok: boolean;
  errors: string[];
}
type Entry = { name: string; role: BadgeRole; password?: string; reset?: true; unlock?: true };
/** 在這裡新增的三種；業師要選課堂和評審，在「業師名單」新增 */
const ADD_ROLES = ['guest', 'teacher', 'staff'] as const satisfies readonly BadgeRole[];
const PLACEHOLDER: Record<(typeof ADD_ROLES)[number], string> = { guest: '巴菲特\n郭台銘', teacher: '王大明\n李小美', staff: '陳小華\n林小安' };

export function BadgesCard({ ctx }: { ctx: AdminCtx }) {
  const { ov, pw } = ctx;
  const [role, setRole] = useState<(typeof ADD_ROLES)[number]>('guest');
  const [text, setText] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const parsed = parseBadges(text);
  const of = (r: BadgeRole) => ov.accounts.filter((a) => a.role === r);
  const suggest = freeGuestNames(ov, 10);

  async function save(entries: Entry[], done: string): Promise<boolean> {
    setBusy(true);
    try {
      // 先檢查一次：有任何一筆不行就都不動
      for (const apply of [false, true]) {
        const r = await rpc<SaveResult>('lab_admin_account_save', { pw, entries, apply });
        if (!r.ok) {
          ctx.notify(r.errors.slice(0, 3).join('；'), 'error');
          return false;
        }
      }
      await refreshOverview(ctx);
      ctx.notify(done);
      return true;
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (parsed.errors.length > 0) return ctx.notify(parsed.errors.slice(0, 3).join('；'), 'error');
    const taken = parsed.entries.filter((x) => ov.accounts.some((a) => a.name === x.name));
    if (taken.length > 0) return ctx.notify(`已經有「${taken.map((x) => x.name).slice(0, 3).join('、')}」這個帳號`, 'error');
    if (await save(parsed.entries.map((x) => ({ ...x, role })), `已建立 ${parsed.entries.length} 個${ROLE_LABEL[role]}帳號`)) {
      setText('');
      setShow(true);
    }
  }

  async function reset(a: AdminAccount, r: BadgeRole) {
    const ok = await ctx.ask({ title: `換掉${a.name}的密碼？`, body: '會產生新的 4 碼，名牌要重印。已經登入的裝置要重新登入，投資和分數不受影響', ok: '換密碼' });
    if (ok && (await save([{ name: a.name, role: r, reset: true }], `${a.name}的密碼換好了`))) setShow(true);
  }

  async function keeper(a: AdminAccount) {
    if (!a.keeper) {
      const ok = await ctx.ask({ title: `${a.name}負責得獎信封？`, body: '登入後會多一頁「得獎信封」，封盤後就看得到得獎組，才來得及在頒獎前把卡片放好。其他後台資料看不到。現在登入的手機要重新登入一次，之後第一支打開的手機才看得到', ok: '好，負責信封' });
      if (!ok) return;
    }
    setBusy(true);
    await ctx.act('lab_admin_keeper', { name: a.name, keeper: !a.keeper }, a.keeper ? `${a.name}看不到得獎信封了` : `${a.name}登入後會看到得獎信封`);
    setBusy(false);
  }

  async function remove(a: AdminAccount) {
    const ok = await ctx.ask({ title: `刪除${a.name}？`, body: '他的投資會一起刪除，手機會回到登入畫面', ok: '刪除', tone: 'danger' });
    if (!ok) return;
    setBusy(true);
    await ctx.act('lab_admin_account_delete', { name: a.name }, `已刪除${a.name}`);
    setBusy(false);
  }

  function download() {
    void downloadBlob(new Blob([badgesCsv(ov)], { type: 'text/csv;charset=utf-8' }), '名牌清單.csv');
    ctx.notify('名牌清單下載好了，裡面有密碼，不要放到公開的地方');
  }

  return (
    <Card id="prep-badges" class="adj bdg">
      <PrepTitle id="prep-badges" />
      <p class="ads-text">名字和 4 碼密碼印在名牌背面，一張名牌一個帳號。來賓用投資名人的暱稱；學生的背面只印「{STUDENT_BACK}」</p>
      <div class="bdg-bar">
        <button type="button" class="btn ads-btn ads-ink" onClick={download}>
          下載名牌清單
        </button>
        <button type="button" class="btn ads-btn" aria-pressed={show} onClick={() => setShow(!show)}>
          {show ? '隱藏密碼' : '顯示密碼'}
        </button>
      </div>

      {BADGE_ROLES.map((r) => {
        const list = of(r);
        return (
          <section key={r} class="bdg-group" aria-labelledby={`bdg-${r}`}>
            <h3 class="ads-h3" id={`bdg-${r}`}>
              {ROLE_LABEL[r]} {list.length} 位
            </h3>
            {r === 'mentor' && (
              <p class="ads-note">
                新增和刪除在<a class="adm-inline-link" href="#prep-judges">業師名單</a>
              </p>
            )}
            {list.length > 0 && (
              <ul class="bdg-list">
                {list.map((a) => (
                  <li key={a.name}>
                    <div class="bdg-who">
                      <strong>{a.name}</strong>
                      <State a={a} />
                      {a.keeper && <span class="bdg-keeper">負責得獎信封</span>}
                    </div>
                    <code class="bdg-pin">{!a.pin ? '沒有' : show ? a.pin : <Hidden />}</code>
                    <div class="bdg-acts">
                      {(a.locked || a.fails >= 5) && (
                        <button type="button" class="ads-link" disabled={busy} aria-label={`解鎖：${a.name}`} onClick={() => void save([{ name: a.name, role: r, unlock: true }], `${a.name}可以登入了`)}>
                          解鎖
                        </button>
                      )}
                      {r === 'staff' && (
                        <button type="button" class="ads-link" disabled={busy} aria-label={`${a.keeper ? '不負責得獎信封' : '負責得獎信封'}：${a.name}`} onClick={() => void keeper(a)}>
                          {a.keeper ? '不負責信封' : '負責信封'}
                        </button>
                      )}
                      <button type="button" class="ads-link" disabled={busy} aria-label={`換密碼：${a.name}`} onClick={() => void reset(a, r)}>
                        換密碼
                      </button>
                      {r !== 'mentor' && (
                        <button type="button" class="ads-link" disabled={busy} aria-label={`刪除：${a.name}`} onClick={() => void remove(a)}>
                          刪除
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <form class="adj-add" onSubmit={add}>
        <h3 class="ads-h3">新增帳號</h3>
        <div class="xt-seg bdg-seg" role="group" aria-label="要新增的身分">
          {ADD_ROLES.map((r) => (
            <button key={r} type="button" class={`seg${r === role ? ' seg-on' : ''}`} aria-pressed={r === role} onClick={() => setRole(r)}>
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>
        <label class="field-label" for="bdg-names">
          每行一個{role === 'guest' ? '暱稱' : '名字'}，密碼會自動產生
        </label>
        <textarea
          id="bdg-names"
          class="text-area"
          rows={4}
          value={text}
          placeholder={PLACEHOLDER[role]}
          spellcheck={false}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <div class="btn-row">
          <button type="submit" class="btn ads-btn ads-main" disabled={busy || parsed.entries.length + parsed.errors.length === 0}>
            {parsed.entries.length > 0 ? `建立 ${parsed.entries.length} 個帳號` : '建立帳號'}
          </button>
          {role === 'guest' && suggest.length > 0 && !text.trim() && (
            <button type="button" class="btn ads-btn" onClick={() => setText(suggest.join('\n'))}>
              填入 {suggest.length} 個投資名人
            </button>
          )}
        </div>
      </form>
    </Card>
  );
}

function State({ a }: { a: AdminAccount }) {
  if (!a.hasPassword) return <span class="adj-nopw">沒有密碼，按換密碼</span>;
  if (a.locked) return <span class="adj-nopw">錯太多次，鎖住了</span>;
  // 一直有人在猜：就算現在沒鎖，也讓助教看得到
  if (a.fails >= 5) return <span class="adj-nopw">輸錯 {a.fails} 次</span>;
  return <span class={a.loggedIn ? 'adj-in' : 'adj-out'}>{a.loggedIn ? '登入過' : '還沒登入'}</span>;
}

function Hidden() {
  return (
    <>
      <span aria-hidden="true">••••</span>
      <span class="ads-sr">密碼已隱藏</span>
    </>
  );
}
