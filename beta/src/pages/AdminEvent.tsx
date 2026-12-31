// 管理員：天使投資獎（結算輸出）、各組作品、帳號、總結投影片（事前準備）
import { render, type ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { splitGroupLabel } from '../../shared/roster.ts';
import { COURSE_IDS, courseLabel, type AdminOverview, type AdminSlide, type CourseId, type Role } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { Card, Eyebrow, pad2 } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { imageToDataUrl } from '../ui/image.ts';
import { Cover } from '../ui/Showcase.tsx';
import { PrepTitle } from './AdminPrep.tsx';

type Act = (fn: string, args: Record<string, unknown>, done?: string) => Promise<boolean>;
type Notify = (text: string, tone?: 'info' | 'error') => void;

/** 把確認框放到整頁最上層：放在卡片裡會被卡片的進場動畫綁住，位置跑掉 */
export function OnTop({ children }: { children: ComponentChildren }) {
  const host = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    host.current = el;
    return () => {
      render(null, el);
      el.remove();
    };
  }, []);
  useLayoutEffect(() => {
    if (host.current) render(<>{children}</>, host.current);
  });
  return null;
}

// ---------- TNDA 天使投資獎（手動選獎） ----------

/** 備用：不看分數，直接選每一場的得獎組別（可複選＝並列）。平常用「業師評分」分頁確認。頒獎走到那一步才公開 */
export function AngelCard({ ov, act, busy }: { ov: AdminOverview; act: Act; busy: boolean }) {
  function toggle(course: CourseId, group: string) {
    const cur = ov.courses[course].angel;
    const next = cur.includes(group) ? cur.filter((g) => g !== group) : [...cur, group];
    void act(
      'lab_admin_angel',
      { course, groups: next },
      next.length ? `${courseLabel(course)}天使投資獎：${next.map((g) => splitGroupLabel(g).short).join('、')}` : `${courseLabel(course)}天使投資獎：已清除`,
    );
  }
  return (
    <Card class="angel-card xt">
      <Eyebrow>TNDA 天使投資獎</Eyebrow>
      <h2 class="card-title">手動選獎（備用）</h2>
      <p class="muted">平常到「業師評分」確認得獎組就好。分數不能用的時候，才在這裡直接點得獎組（可並列），頒獎時才揭曉</p>
      {COURSE_IDS.map((c) => {
        const cur = ov.courses[c].angel;
        const groups = ov.courses[c].groups;
        if (groups.length === 0) return null;
        return (
          <div class="angel-course" key={c}>
            <div class="angel-head">
              <strong>{courseLabel(c)}</strong>
              <span class={cur.length ? 'angel-set' : 'muted'}>{cur.length ? `得獎：${cur.map((g) => splitGroupLabel(g).short).join('、')}` : '還沒選'}</span>
            </div>
            <div class="angel-groups" role="group" aria-label={`${courseLabel(c)}天使投資獎得獎組別`}>
              {groups.map((g) => {
                const on = cur.includes(g);
                return (
                  <button key={g} class={`btn btn-sm angel-pick${on ? ' on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => toggle(c, g)}>
                    {on ? '★ ' : ''}
                    {splitGroupLabel(g).short}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

// ---------- 各組作品：封面與一句話介紹（slogan） ----------

export function GroupsCard({ ov, act, busy, notify }: { ov: AdminOverview; act: Act; busy: boolean; notify: Notify }) {
  const [course, setCourse] = useState<CourseId>(ov.active);
  const list = ov.groupInfo[course];
  return (
    <Card id="prep-groups" class="xt">
      <PrepTitle id="prep-groups" />
      <p class="muted">暗盤輪播、頒獎時顯示。照片建議 16:9</p>
      <div class="xt-seg" role="group" aria-label="課堂">
        {COURSE_IDS.map((c) => (
          <button key={c} type="button" class={`seg${c === course ? ' seg-on' : ''}`} aria-pressed={c === course} onClick={() => setCourse(c)}>
            {courseLabel(c)}
          </button>
        ))}
      </div>
      <div class="group-admin-list">
        {list.map((g, i) => (
          <GroupRow key={`${course}|${g.group}`} course={course} index={i} info={g} act={act} busy={busy} notify={notify} />
        ))}
        {list.length === 0 && <p class="muted">還沒有名單</p>}
      </div>
    </Card>
  );
}

function GroupRow({
  course,
  index,
  info,
  act,
  busy,
  notify,
}: {
  course: CourseId;
  index: number;
  info: { group: string; slogan: string; coverVer: number | null };
  act: Act;
  busy: boolean;
  notify: Notify;
}) {
  const [slogan, setSlogan] = useState(info.slogan);
  const confirm = useConfirm();
  useEffect(() => setSlogan(info.slogan), [info.slogan]);
  const { short, nick } = splitGroupLabel(info.group);
  const id = useId();

  async function upload(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const cover = await imageToDataUrl(file);
      await act('lab_admin_group', { course, grp: info.group, cover }, `${short}的封面已更新`);
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }

  async function removeCover() {
    if (!(await confirm.ask({ title: `刪除${short}的封面？`, ok: '刪除封面', tone: 'danger' }))) return;
    await act('lab_admin_group', { course, grp: info.group, clear_cover: true }, '已刪除封面');
  }

  return (
    <div class="group-admin">
      {confirm.node && <OnTop>{confirm.node}</OnTop>}
      <div class="group-admin-cover">
        <Cover course={course} group={info.group} ver={info.coverVer} index={index} />
      </div>
      <div class="group-admin-body">
        <div class="group-admin-name">
          <strong>{short}</strong> {nick && <span class="muted">{nick}</span>}
        </div>
        <label class="field-label" for={id}>
          <span class="ads-sr">{short}的</span>一句話介紹
        </label>
        <div class="amount-editor-row">
          <input id={id} class="text-input" value={slogan} maxLength={200} placeholder="讓每一次觸碰都被看見" onInput={(e) => setSlogan((e.target as HTMLInputElement).value)} />
          <button class="btn btn-primary" disabled={busy || slogan === info.slogan} onClick={() => act('lab_admin_group', { course, grp: info.group, slogan }, `${short}的介紹已儲存`)}>
            儲存
          </button>
        </div>
        <div class="btn-row">
          <label class="btn file-btn">
            {info.coverVer === null ? '上傳封面照片' : '更換封面照片'}
            <input type="file" accept="image/*" aria-label={`${info.coverVer === null ? '上傳封面照片' : '更換封面照片'}：${short}`} onChange={upload} />
          </label>
          {info.coverVer !== null && (
            <button type="button" class="btn btn-danger" disabled={busy} aria-label={`刪除封面：${short}`} onClick={() => void removeCover()}>
              刪除封面
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- 帳號 ----------

interface SaveResult {
  ok: boolean;
  applied: boolean;
  errors: string[];
  created: number;
  updated: number;
}
type PasswordEntry = { name: string; role: Role; password: string };

/** 學生密碼和來賓。業師另外在「業師名單」管理（每人一組密碼） */
export function AccountsCard({ ov, pw, onChanged, notify }: { ov: AdminOverview; pw: string; onChanged: () => Promise<void>; notify: Notify }) {
  const [pwCsv, setPwCsv] = useState('');
  const [busy, setBusy] = useState(false);
  /** 正在改誰的密碼 */
  const [editing, setEditing] = useState<string | null>(null);
  const confirm = useConfirm();
  const students = ov.accounts.filter((a) => a.role === 'student');
  const noPw = students.filter((a) => !a.hasPassword);
  const guests = ov.accounts.filter((a) => a.role === 'guest');
  const mentors = ov.accounts.filter((a) => a.role === 'mentor').length;

  async function save(entries: PasswordEntry[], done: string) {
    setBusy(true);
    try {
      const preview = await rpc<SaveResult>('lab_admin_account_save', { pw, entries, apply: false });
      if (!preview.ok) {
        notify(preview.errors.slice(0, 3).join('；'), 'error');
        return false;
      }
      await rpc<SaveResult>('lab_admin_account_save', { pw, entries, apply: true });
      await onChanged();
      notify(done);
      return true;
    } catch (err) {
      notify((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function importPasswords() {
    const entries: PasswordEntry[] = [];
    for (const line of pwCsv.split(/\r?\n/)) {
      const [name, raw] = line.split(/[\t,，]/).map((s) => s?.trim() ?? '');
      if (!name || !raw || name === '姓名') continue;
      // 從試算表貼上時，生日四碼常被當成數字吃掉開頭的 0（0403 → 403）：補回 4 碼
      const password = /^\d{1,3}$/.test(raw) ? raw.padStart(4, '0') : raw;
      entries.push({ name, role: 'student', password });
    }
    if (entries.length === 0) return notify('沒有讀到「姓名, 密碼」', 'error');
    if (await save(entries, `已設定 ${entries.length} 位學生的密碼`)) setPwCsv('');
  }

  async function remove(name: string) {
    const ok = await confirm.ask({ title: `刪除來賓「${name}」？`, body: '他的投資也會一起刪除，手機會回到登入畫面', ok: '刪除', tone: 'danger' });
    if (!ok) return;
    setBusy(true);
    try {
      await rpc('lab_admin_account_delete', { pw, name });
      await onChanged();
      notify(`已刪除「${name}」`);
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function guestRule() {
    setBusy(true);
    try {
      await rpc('lab_admin_guest_rule', { pw, on_off: !ov.guestOneDevice });
      await onChanged();
      notify(ov.guestOneDevice ? '同一台裝置可以登入多位來賓' : '一台裝置限一位來賓');
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const row = (a: AdminOverview['accounts'][number]) => (
    <li key={a.name}>
      <span class="account-name">{a.name}</span>
      {a.locked && <span class="form-error">鎖定中</span>}
      {editing === a.name ? (
        <PasswordForm
          name={a.name}
          placeholder={a.role === 'student' ? '生日四碼，例如 0403' : '新密碼'}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async (password) => {
            if (await save([{ name: a.name, role: a.role, password }], `「${a.name}」的密碼改好了`)) setEditing(null);
          }}
        />
      ) : (
        <span class="account-tools">
          <button type="button" class="link-btn" disabled={busy} aria-label={`${a.hasPassword ? '改密碼' : '設定密碼'}：${a.name}`} onClick={() => setEditing(a.name)}>
            {a.hasPassword ? '改密碼' : '設定密碼'}
          </button>
          {a.role === 'guest' && (
            <button type="button" class="link-btn" disabled={busy} aria-label={`刪除：${a.name}`} onClick={() => void remove(a.name)}>
              刪除
            </button>
          )}
        </span>
      )}
    </li>
  );

  return (
    <Card id="prep-accounts" class="xt">
      <PrepTitle id="prep-accounts" note="與來賓" />
      <p class="muted">學生用姓名和生日四碼登入，來賓自己打名字和 TNDA 就能進來。連續錯 5 次會鎖 1 分鐘</p>
      <p class="muted">
        業師不在這裡，到<a class="adm-inline-link" href="#prep-judges">業師名單</a>新增和改密碼，每人一組
      </p>
      <div class="stat-row">
        <div class="stat">
          <div class="stat-label">學生</div>
          <div class="stat-value">{students.length - noPw.length}</div>
          <div class="muted">／{students.length} 位有密碼</div>
        </div>
        <div class="stat">
          <div class="stat-label">來賓</div>
          <div class="stat-value">{guests.length}</div>
          <div class="muted">位登入過</div>
        </div>
        <div class="stat">
          <div class="stat-label">業師</div>
          <div class="stat-value">{mentors}</div>
          <div class="muted">位，在業師名單</div>
        </div>
      </div>

      <h3 class="sub-title">學生密碼</h3>
      {noPw.length > 0 && (
        <>
          <p class="form-error">{noPw.length} 位還沒有密碼，不能登入</p>
          <ul class="account-list">{noPw.map(row)}</ul>
        </>
      )}
      <details class="roster-course">
        <summary>全部學生（{students.length} 位）</summary>
        <ul class="account-list">{students.filter((a) => a.hasPassword).map(row)}</ul>
      </details>
      <label class="field-label" for="pw-csv">
        一次設定很多位（每行「姓名, 密碼」）
      </label>
      <textarea
        id="pw-csv"
        class="text-area"
        rows={3}
        value={pwCsv}
        placeholder={'王小明, 0403\n李小華, 1103'}
        spellcheck={false}
        onInput={(e) => setPwCsv((e.target as HTMLTextAreaElement).value)}
      />
      <div class="btn-row">
        <button type="button" class="btn btn-primary" disabled={busy || !pwCsv.trim()} onClick={() => void importPasswords()}>
          設定密碼
        </button>
      </div>

      <h3 class="sub-title">來賓</h3>
      <p class="muted">
        {ov.guestOneDevice
          ? '一台裝置限一位來賓，同一支手機換名字會被擋。刪掉來賓後，那台裝置就能換人登入'
          : '沒有限制，同一支手機換名字就能再投一次，投資會算進一飛沖天獎'}
      </p>
      <div class="btn-row">
        <button type="button" class="btn btn-outline" disabled={busy} onClick={() => void guestRule()}>
          {ov.guestOneDevice ? '取消這個限制' : '改成一台裝置限一位來賓'}
        </button>
      </div>
      {guests.length === 0 ? <p class="muted">還沒有來賓登入</p> : <ul class="account-list">{guests.map(row)}</ul>}
      {confirm.node && <OnTop>{confirm.node}</OnTop>}
    </Card>
  );
}

/** 帳號列裡的小表單：直接打新密碼 */
function PasswordForm({
  name,
  placeholder,
  busy,
  onSave,
  onCancel,
}: {
  name: string;
  placeholder: string;
  busy: boolean;
  onSave: (password: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  return (
    <form
      class="pw-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) void onSave(value.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <input
        ref={input}
        class="text-input"
        value={value}
        maxLength={40}
        placeholder={placeholder}
        aria-label={`「${name}」的新密碼`}
        autocapitalize="off"
        autocomplete="off"
        spellcheck={false}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
      />
      <button type="submit" class="btn btn-primary" disabled={busy || !value.trim()}>
        儲存
      </button>
      <button type="button" class="btn" disabled={busy} onClick={onCancel}>
        取消
      </button>
    </form>
  );
}

// ---------- 業師總結投影片 ----------

type DraftSlide = AdminSlide & { key: string; preview?: string | null };

let seq = 0;
const toDraft = (s: AdminSlide): DraftSlide => ({ ...s, key: `s${s.id ?? `n${++seq}`}` });

export function SlidesCard({ ov, act, busy, notify }: { ov: AdminOverview; act: Act; busy: boolean; notify: Notify }) {
  const sig = JSON.stringify(ov.slides);
  const [draft, setDraft] = useState<DraftSlide[]>(() => ov.slides.map(toDraft));
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(ov.slides.map(toDraft));
  }, [sig]);

  function update(i: number, patch: Partial<DraftSlide>) {
    setDraft((d) => d.map((s, j) => (j === i ? { ...s, ...patch } : s)));
    setDirty(true);
  }
  function move(i: number, dir: -1 | 1) {
    setDraft((d) => {
      const next = d.slice();
      const j = i + dir;
      if (j < 0 || j >= next.length) return d;
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
    setDirty(true);
  }
  async function pickImage(i: number, e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const data = await imageToDataUrl(file);
      update(i, { image: data, preview: data });
    } catch (err) {
      notify((err as Error).message, 'error');
    }
  }
  async function saveAll() {
    const slides = draft.map(({ key: _k, preview: _p, imageVer: _v, ...s }) => s);
    // 儲存失敗（網路、圖片太大…）要保留「未儲存」，不然重新整理就不見了
    if (await act('lab_admin_slides', { slides }, '總結投影片已儲存')) setDirty(false);
  }

  return (
    <Card id="prep-slides" class="xt">
      <PrepTitle id="prep-slides" />
      <p class="muted">頒獎後按「業師總結」播放；數字回顧自動帶入</p>
      <ol class="slide-admin-list">
        {draft.map((s, i) => (
          <li key={s.key} class="slide-admin">
            <div class="slide-admin-head">
              <span class="rule-num">{pad2(i + 1)}</span>
              <select value={s.kind} aria-label={`第 ${i + 1} 頁的種類`} onChange={(e) => update(i, { kind: (e.target as HTMLSelectElement).value as AdminSlide['kind'] })}>
                <option value="title">標題頁</option>
                <option value="text">內容頁</option>
                <option value="recap">數字回顧（自動）</option>
              </select>
              <span class="slide-admin-tools">
                <button type="button" class="link-btn" aria-label={`上移：第 ${i + 1} 頁`} onClick={() => move(i, -1)} disabled={i === 0}>
                  上移
                </button>
                <button type="button" class="link-btn" aria-label={`下移：第 ${i + 1} 頁`} onClick={() => move(i, 1)} disabled={i === draft.length - 1}>
                  下移
                </button>
                <button
                  type="button"
                  class="link-btn"
                  aria-label={`刪除：第 ${i + 1} 頁`}
                  onClick={() => {
                    setDraft((d) => d.filter((_, j) => j !== i));
                    setDirty(true);
                  }}
                >
                  刪除
                </button>
              </span>
            </div>
            <input class="text-input" value={s.title} placeholder="標題" aria-label={`第 ${i + 1} 頁的標題`} maxLength={200} onInput={(e) => update(i, { title: (e.target as HTMLInputElement).value })} />
            <input class="text-input" value={s.subtitle} placeholder="副標（業師姓名、公司）" aria-label={`第 ${i + 1} 頁的副標`} maxLength={300} onInput={(e) => update(i, { subtitle: (e.target as HTMLInputElement).value })} />
            {s.kind !== 'recap' && (
              <textarea class="text-area" rows={4} value={s.body} placeholder="內文，一行一點" aria-label={`第 ${i + 1} 頁的內文`} maxLength={3000} onInput={(e) => update(i, { body: (e.target as HTMLTextAreaElement).value })} />
            )}
            {s.kind === 'text' && (
              <div class="btn-row">
                <label class="btn file-btn">
                  {s.preview || (s.imageVer !== null && s.imageVer !== undefined && s.image !== null) ? '更換圖片' : '加入圖片'}
                  <input type="file" accept="image/*" aria-label={`第 ${i + 1} 頁的圖片`} onChange={(e) => pickImage(i, e)} />
                </label>
                {(s.preview || (s.imageVer != null && s.image !== null)) && (
                  <button class="btn btn-danger" onClick={() => update(i, { image: null, preview: null })}>
                    移除圖片
                  </button>
                )}
                {s.preview && <img class="slide-admin-thumb" src={s.preview} alt="" />}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div class="btn-row">
        <button
          class="btn"
          onClick={() => {
            setDraft((d) => [...d, toDraft({ kind: 'text', title: '', subtitle: '', body: '' })]);
            setDirty(true);
          }}
        >
          新增一頁
        </button>
        <button class="btn btn-primary" disabled={busy || !dirty} onClick={saveAll}>
          {dirty ? '儲存投影片' : '已儲存'}
        </button>
      </div>
    </Card>
  );
}
