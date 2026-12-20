import { needs, assessNeeds, hasCompleteNeeds } from './communication.js';
import { figure, mountFigure, turnFigure } from './figure.js';
import { recordingControls } from './media.js';

const $ = (selector, root = document) => root.querySelector(selector);
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, char => escapeMap[char]);
const app = $('#app');
const dialog = $('#dialog');
const notice = $('#notice');
const roles = { mentee: 'メンティー', mentor: 'メンター' };
const dateDisplay = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' });
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const dateText = value => value ? dateDisplay.format(new Date(value)) : '';
const brand = compact => '<a class="brand" href="#" aria-label="KASANE ホーム"><picture>'
  + (compact ? '<source media="(max-width: 760px)" srcset="/kasane-mark.svg">' : '')
  + '<img src="/kasane.svg" width="226" height="48" alt="KASANE"></picture></a>';
const arrow = '<svg class="arrow" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 16 16 4M4 4H16V16"/></svg>';
const sessionFields = {
  summary: '面談の要点',
  situation: '本人が話した状態・気になっていること',
  goal: 'どうなりたいか',
  options: 'どんな選択肢があるか',
  will: '本人が選んだ最初の一歩',
  communication_review: '今回の関わり方と次回の問い',
  mentor_review: 'メンターの振り返り',
};
const state = { me: null, people: [], person: null, session: null, sessions: [], need: null, leave: null, dirty: false };
let activeView = 0;
let noticeTimer;

export function notify(message, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 6500 : 3300);
}

export async function api(path, method = 'GET', value, headers = {}) {
  const binary = value instanceof Blob;
  const response = await fetch('/api' + path, {
    method,
    headers: value === undefined ? {} : {
      'Content-Type': binary ? value.type || 'application/octet-stream' : 'application/json',
      ...(binary ? { 'X-Recording-Consent': 'confirmed' } : {}),
      ...headers,
    },
    body: value === undefined ? undefined : binary ? value : JSON.stringify(value),
  });
  if (response.status === 204) return null;
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '操作を完了できませんでした。'), { status: response.status });
  return result;
}

export async function busy(button, task) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    return await task();
  } catch (error) {
    notify(error.message, true);
    return undefined;
  } finally {
    button.disabled = false;
  }
}

function field(label, name, value, options = {}) {
  const id = esc(name);
  const description = options.hint ? '<small>' + esc(options.hint) + '</small>' : '';
  const control = options.type === 'textarea'
    ? '<textarea name="' + id + '" maxlength="' + (options.max || 12000) + '" rows="' + (options.rows || 3) + '">' + esc(value) + '</textarea>'
    : '<input name="' + id + '" type="' + (options.type || 'text') + '" value="' + esc(value) + '"'
      + (options.max ? ' maxlength="' + options.max + '"' : '') + (options.required ? ' required' : '') + '>';
  return '<label class="field"><span>' + esc(label) + '</span>' + description + control + '</label>';
}

function showDialog(title, content, label, accept, { danger = false, wide = false } = {}) {
  dialog.classList.toggle('wide', wide);
  dialog.innerHTML = '<form><header><h2 id="dialog-title">' + esc(title) + '</h2>'
    + '<button type="button" class="icon-button" data-close aria-label="閉じる">×</button></header>'
    + '<div class="dialog-body">' + content + '<p class="form-error" role="alert" hidden></p></div><footer>'
    + '<button type="button" class="button" data-close>キャンセル</button>'
    + '<button class="button ' + (danger ? 'danger' : 'primary') + '" type="submit">' + esc(label) + '</button></footer></form>';
  dialog.querySelectorAll('[data-close]').forEach(button => button.onclick = () => dialog.close());
  const form = $('form', dialog);
  form.onsubmit = async event => {
    event.preventDefault();
    const button = $('button[type="submit"]', form);
    const formError = $('.form-error', form);
    button.disabled = true;
    formError.hidden = true;
    try {
      await accept(new FormData(form), form);
      dialog.close();
    } catch (error) {
      formError.textContent = error.message;
      formError.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
  dialog.showModal();
}

function currentHash() {
  return location.hash.slice(1);
}

function move(hash) {
  if (currentHash() === hash) return renderRoute();
  location.hash = hash;
}

function showLogin() {
  app.innerHTML = '<div class="frame"><header class="topbar">' + brand(false) + '</header>'
    + '<main class="login"><div class="login-art">' + figure + '</div><section class="login-panel">'
    + '<h1>ログイン</h1><p class="muted">登録済みのメールアドレスに確認コードをお送りします。</p>'
    + '<form id="login-form">' + field('メールアドレス', 'email', '', { type: 'email', required: true })
    + '<div id="otp-field" hidden><label class="field"><span>確認コード</span>'
    + '<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code"></label></div>'
    + '<p class="form-error" role="alert" hidden></p><button class="button primary" type="submit">確認コードを送る</button>'
    + '<button data-use-code class="plain-button" type="button">受け取ったコードを入力</button>'
    + '<div id="otp-actions" class="buttons" hidden><button data-resend class="plain-button" type="button">コードを再送</button>'
    + '<button data-change-email class="plain-button" type="button">メールアドレスを変更</button></div></form></section></main></div>';
  mountFigure(app);
  const form = $('#login-form');
  const email = form.elements.email;
  email.autocomplete = 'email';
  const code = form.elements.code;
  const feedback = $('.form-error', form);
  const submit = $('button[type="submit"]', form);
  let waiting = false;

  function showCodeEntry() {
    waiting = true;
    $('.login-panel h1').textContent = '確認コードを入力';
    $('.login-panel .muted').textContent = 'メールに届いた6桁のコードを入力してください。';
    email.readOnly = true;
    $('#otp-field').hidden = false;
    $('#otp-actions').hidden = false;
    $('[data-use-code]', form).hidden = true;
    code.required = true;
    code.focus();
    submit.textContent = 'ログイン';
  }

  async function send(button, verify) {
    if (verify && !form.reportValidity()) return;
    feedback.hidden = true;
    button.disabled = true;
    try {
      if (verify) {
        await api('/auth/verify', 'POST', { email: email.value, code: code.value });
        notice.hidden = true;
        await boot();
      } else {
        await api('/auth/code', 'POST', { email: email.value });
        showCodeEntry();
        notify('確認コードをリクエストしました。登録済みのアドレスの受信箱を確認してください。');
      }
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    send(submit, waiting);
  };
  $('[data-use-code]', form).onclick = () => {
    if (email.reportValidity()) showCodeEntry();
  };
  $('[data-resend]', form).onclick = event => send(event.currentTarget, false);
  $('[data-change-email]', form).onclick = () => {
    showLogin();
    $('#login-form').elements.email.focus();
  };
}

function personLinks(filter = '') {
  const query = filter.trim().toLocaleLowerCase('ja');
  return state.people.filter(person => person.name.toLocaleLowerCase('ja').includes(query)).map(person =>
    '<a class="person-link' + (person.id === state.person?.id ? ' selected' : '') + '" href="#mentee/' + esc(person.id) + '">'
      + '<span class="avatar" aria-hidden="true">' + esc(Array.from(person.name)[0]) + '</span><span>' + esc(person.name) + '</span></a>'
  ).join('') || '<p class="search-empty">' + (query ? '該当するメンティーはいません。' : 'メンティーがいません。') + '</p>';
}

function directory() {
  return '<div class="directory"><label class="search">'
    + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>'
    + '<input id="person-search" type="search" autocomplete="off" aria-label="メンティーを検索" placeholder="名前で検索"></label>'
    + '<nav class="people" aria-label="メンティー一覧">' + personLinks() + '</nav></div>';
}

function bindDirectory(root) {
  const input = $('#person-search', root);
  if (!input) return;
  input.oninput = () => { $('.people', root).innerHTML = personLinks(input.value); };
}
function shell(content, { person, meeting = false, action = '', count = 0 } = {}) {
  const name = person ? esc(person.name) + 'さん' : '';
  const title = !person ? '' : meeting
    ? '<a class="switcher" href="#mentee/' + esc(person.id) + '"><span aria-hidden="true">‹</span> <span class="person-name">' + name + '</span></a>'
    : '<button class="switcher" id="choose" aria-label="メンティーを切り替え　' + name + '"><span class="person-name">' + name + '</span><i aria-hidden="true"></i></button>';
  app.innerHTML = '<div class="frame' + (meeting ? ' meeting' : '') + '">'
    + '<header class="topbar">' + brand(Boolean(person)) + title + '<div class="bar-end">' + action
    + '<details class="account"><summary aria-label="アカウントと設定">'
    + '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/>'
    + '<circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></summary>'
    + '<div class="menu">' + (meeting ? '' : '<small>' + esc(state.me.email) + '</small>')
    + (person && !meeting ? '<button id="edit-person">プロフィールを編集</button><button id="print">印刷・PDF</button>'
      + '<button data-person>メンティーを追加</button>' : '')
    + '<button id="logout">ログアウト</button></div></details></div></header>'
    + '<main class="main" id="main">' + content + '</main></div>';
  mountFigure(app, count);
  const menu = $('.account');
  menu.addEventListener('click', e => { if (e.target.closest('button')) menu.open = false; });
  bindDirectory(app);
  $('#choose')?.addEventListener('click', () => {
    dialog.classList.remove('wide');
    dialog.innerHTML = '<header><h2 id="dialog-title">メンティーを選択</h2><button class="icon-button" aria-label="閉じる" data-close>×</button></header>'
      + '<div class="dialog-body">' + directory() + '</div><footer><button class="button primary" data-create>＋ メンティーを追加</button></footer>';
    bindDirectory(dialog);
    $('[data-close]', dialog).onclick = () => dialog.close();
    $('.people', dialog).onclick = e => { if (e.target.closest('a')) dialog.close(); };
    $('[data-create]', dialog).onclick = () => { dialog.close(); editPerson(); };
    dialog.showModal();
    $('#person-search', dialog).focus();
  });
  app.querySelectorAll('[data-person]').forEach(button => button.onclick = () => editPerson());
  $('#logout').onclick = event => busy(event.currentTarget, async () => {
    if ((state.dirty && !confirm('保存していない変更を破棄しますか？')) || state.leave?.()) return;
    await api('/auth/logout', 'POST');
    state.me = null;
    state.people = [];
    state.sessions = [];
    dialog.replaceChildren();
    state.person = null;
    state.session = null;
    state.dirty = false;
    state.leave = null;
    history.replaceState(null, '', location.pathname);
    showLogin();
  });
}

async function refreshPeople() {
  state.people = await api('/mentees');
}

function ratingFields(person) {
  const choices = [
    [1, 'とても低い'], [2, '低い'], [3, '普通'], [4, '高い'], [5, 'とても高い'],
  ];
  const groups = needs.map(need => '<fieldset class="ratings-group"><legend>' + esc(need.label) + ' '
    + '<span>' + esc(need.plain) + '</span></legend>' + need.items.map(([key, label, hint]) =>
      '<div class="rating-entry"><div><strong id="label-' + key + '">' + esc(label) + '</strong>'
      + '<small id="hint-' + key + '">' + esc(hint) + '</small></div>'
      + '<div role="radiogroup" aria-labelledby="label-' + key + '" aria-describedby="hint-' + key + '">'
      + choices.map(([value, description]) => '<label><input type="radio" name="' + key + '" value="' + value
        + '" aria-label="' + value + ' ' + description + '" required' + (person.ratings?.[key] === value ? ' checked' : '')
        + '><span>' + value + '</span></label>').join('') + '</div></div>').join('') + '</fieldset>').join('');
  return '<section class="rating-assessment"><h3>欲求タイプの確認</h3>'
    + '<p class="muted">本人にとっての大切さを選んでください。1 はとても低い、5 はとても高いです。</p>'
    + '<div class="ratings-groups">' + groups + '</div>'
    + field('確認日', 'rated_on', person.rated_on || today(), { type: 'date', required: true })
    + '</section>';
}

function readNeeds(data) {
  const ratings = {};
  for (const { items } of needs) for (const [key] of items) {
    if (data.get(key)) ratings[key] = Number(data.get(key));
  }
  return { ratings, rated_on: data.get('rated_on') || null };
}

function watchNeeds() {
  const form = $('form', dialog);
  const result = document.createElement('p');
  result.className = 'rating-result';
  result.setAttribute('aria-live', 'polite');
  $('footer', form).prepend(result);
  const update = () => {
    const { scores, leaders } = assessNeeds(readNeeds(new FormData(form)));
    const count = scores.reduce((total, score) => total + score.count, 0);
    result.textContent = leaders.length
      ? '欲求タイプ　' + leaders.map(score => score.label).join(' ／ ')
      : count + ' / 15項目を入力済み';
  };
  form.addEventListener('input', update);
  update();
}

function editPerson(person) {
  const detail = person ?? { name: '', context: '', communication_note: '', ratings: {}, rated_on: null };
  const fields = field('名前', 'name', detail.name, { required: true, max: 100 })
    + (person ? '' : '<details class="optional"><summary>担当や関わり方を記入する（任意）</summary>')
    + field('担当・背景', 'context', detail.context, { type: 'textarea' })
    + field('本人が希望する関わり方', 'communication_note', detail.communication_note,
      { type: 'textarea', hint: '例　事前に話題を知っておきたい。まず自分で整理する時間がほしい。' }) + (person ? '' : '</details>');
  showDialog(person ? 'メンティーを編集' : 'メンティーを追加',
    fields + (person ? '' : ratingFields(detail)),
    '保存', async data => {
      const profile = person ? { ratings: detail.ratings, rated_on: detail.rated_on } : readNeeds(data);
      const value = { name: data.get('name'), context: data.get('context'), communication_note: data.get('communication_note'), ...profile };
      const saved = await api(person ? '/mentees/' + person.id : '/mentees', person ? 'PATCH' : 'POST',
        person ? { ...value, version: person.version } : value);
      await refreshPeople();
      notify('メンティーを保存しました。');
      move('mentee/' + saved.id);
    }, { wide: !person });
  if (!person) watchNeeds();
}

function editRatings(person) {
  showDialog('本人と確認した内容を記録', ratingFields(person), '保存', async data => {
    const assessment = readNeeds(data);
    await api('/mentees/' + person.id, 'PATCH', {
      name: person.name, context: person.context, communication_note: person.communication_note,
      ...assessment, version: person.version,
    });
    state.need = null;
    notify('本人の回答を保存しました。');
    renderRoute();
  }, { wide: true });
  watchNeeds();
}

function newSession(person) {
  if (!hasCompleteNeeds(person)) return editRatings(person);
  showDialog(person.name + 'さんとの面談',
    field('面談日', 'held_on', today(), { type: 'date', required: true })
      + field('タイトル', 'title', '定例1on1', { required: true, max: 120 }),
    '録音の準備へ', async data => {
      const session = await api('/mentees/' + person.id + '/sessions', 'POST', Object.fromEntries(data));
      move('session/' + session.id);
    });
}

function graph({ scores, leaders }, person) {
  return '<section class="sheet chart"><div class="section-head"><div><h2>本人が大切にしていること</h2>'
    + '<p>' + (leaders.length ? '本人と確認した回答の平均 · ' + dateText(person.rated_on) : '全15項目を入力すると欲求タイプが表示されます。') + '</p></div>'
    + '<button class="button small no-print" id="edit-ratings">' + (leaders.length ? '回答を編集' : '回答を記録') + '</button></div>'
    + (leaders.length ? '<p class="profile-type"><span>欲求タイプ</span><strong>'
      + esc(leaders.map(score => score.label).join(' ／ ')) + '</strong></p>' : '')
    + '<div class="chart-axis" aria-hidden="true"><span>0</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span></div>'
    + scores.map(score => '<div class="chart-row"><span>' + esc(score.label) + '<small>' + esc(score.plain) + '</small></span>'
      + '<meter min="0" max="5" value="' + (score.value ?? 0) + '" aria-label="' + esc(score.label) + '"'
      + ' aria-valuetext="' + (score.count ? score.value.toFixed(2) + ' / 5' : '未回答') + '"></meter>'
      + '<span class="chart-value">' + (score.count ? score.value.toFixed(2) : '—')
      + '<small>' + score.count + '/' + score.items.length + ' 項目</small></span></div>').join('')
    + '</section>';
}

function guideContent(score) {
  return '<div class="guide-intent"><strong>' + esc(score.label) + 'を大切にする場面</strong>'
    + '<p>' + esc(score.intent) + '</p></div>'
    + '<dl class="guide-points"><div><dt>仕事の依頼</dt><dd>' + esc(score.ask) + '</dd></div>'
    + '<div><dt>1on1での問い</dt><dd>' + esc(score.meeting) + '</dd></div>'
    + '<div><dt>承認</dt><dd>' + esc(score.recognize) + '</dd></div></dl>'
    + '<p class="observation"><strong>確認の手がかり</strong> ' + esc(score.observe) + '</p>';
}

function guide({ scores, leaders }) {
  if (!leaders.length) {
    return '<section class="sheet guide"><div class="section-head"><h2>関わり方のヒント</h2></div>'
      + '<p class="muted">本人の回答がそろうと、欲求タイプに合った声かけの例を確認できます。</p></section>';
  }
  const score = scores.find(item => item.label === state.need) ?? leaders[0];
  return '<section class="sheet guide"><div class="section-head"><div><h2>関わり方のヒント</h2>'
    + '<p>本人の希望に合う言葉を選ぶための例</p></div></div>'
    + '<label class="guide-choice no-print"><span>観点</span><select id="guide-select">'
    + scores.map(item => '<option' + (item.label === score.label ? ' selected' : '') + '>' + esc(item.label) + '</option>').join('')
    + '</select></label><div id="guide-content">' + guideContent(score) + '</div></section>';
}

function showAction(action, session) {
  return '<label class="overview-action"><input type="checkbox" data-action="' + esc(action.id) + '" data-session="'
    + esc(session.id) + '"' + (action.done ? ' checked' : '') + '><span><strong>' + esc(action.text) + '</strong>'
    + '<small>' + esc(roles[action.role]) + (action.due ? ' · ' + dateText(action.due) + 'まで' : '')
    + '</small></span></label>';
}

function meetingRecap(row, latest) {
  const more = (label, value) => value ? '<div class="previous-note"><strong>' + label
    + '</strong><p class="body-text">' + esc(value) + '</p></div>' : '';
  return '<div class="section-head"><div><h2>' + (latest ? '前回の要点' : 'この回の要点') + '</h2>'
    + '<p>' + dateText(row.held_on) + ' · ' + esc(row.title) + '</p></div>'
    + '<a class="text-link no-print" href="#session/' + esc(row.id) + '">記録を開く</a></div>'
    + '<p class="body-text">' + esc(row.summary || '要点は未入力です。') + '</p>'
    + more('目指す姿', row.goal) + more('次回の問い', row.communication_review);
}

function bindStory(records, assessment, drafts) {
  const panel = $('#moment');
  if (!records.length) {
    const rated = assessment.leaders.length > 0;
    const heading = !rated ? '本人が大切にしていることを聞いてみましょう。'
      : drafts.length ? '最初の記録を、残しましょう。' : '最初の1on1を始めましょう。';
    const caption = !rated ? '15項目に回答すると、欲求タイプと声かけの例が分かります。'
      : assessment.leaders[0].meeting;
    panel.innerHTML = '<div class="eyebrow">' + (rated ? '初回の面談' : '面談の準備') + '</div>'
      + '<h2>' + heading + '</h2><p>' + (rated ? '<strong>問いかけの例</strong>　' : '') + esc(caption) + '</p>';
    return;
  }
  const days = $('.days');
  const older = $('#older'), newer = $('#newer');
  let offset = 0;
  function select(index, navigate) {
    const row = records[index];
    const ordinal = records.length - index;
    const status = row.situation || row.summary || row.title;
    const label = row.situation ? '本人が話した状態' : row.summary ? '面談の要点' : '面談の記録';
    const next = row.will || row.actions.find(action => action.role === 'mentee')?.text;
    const secondary = next || row.goal;
    const short = (text, n) => {
      const chars = Array.from(text);
      return esc(chars.length > n ? chars.slice(0, n).join('') + '…' : text);
    };
    panel.innerHTML = `<div class="eyebrow">第${ordinal}回　${dateText(row.held_on)}　${label}</div>
      <h2 class="${status.length > 38 ? 'compact' : ''}">${short(status, 98)}</h2>
      ${secondary ? `<p><strong>${next ? '次の一歩' : '目指す姿'}</strong>　${short(secondary, 76)}</p>` : ''}
      <a class="text-link" href="#session/${esc(row.id)}">この記録を開く ${arrow}</a>`;
    for (const button of days.children) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.index) === index));
    }
    $('#recap').innerHTML = meetingRecap(row, index === 0);
    turnFigure(ordinal);
    if (navigate && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: 'start' });
  }
  function page(start, navigate = true) {
    offset = start;
    days.innerHTML = records.slice(offset, offset + 3).map((row, i) =>
      `<button data-index="${offset + i}" aria-label="${dateText(row.held_on)}　${esc(row.title)}">
        <time datetime="${esc(row.held_on)}">${esc(row.held_on.replaceAll('-', ' / '))}</time><span>${esc(row.title)}</span></button>`
    ).reverse().join('');
    if (older) {
      older.disabled = offset + 3 >= records.length;
      newer.disabled = !offset;
    }
    select(offset, navigate);
  }
  days.onclick = e => {
    const button = e.target.closest('[data-index]');
    if (button) select(Number(button.dataset.index), true);
  };
  if (older) {
    older.onclick = () => page(offset + 3);
    newer.onclick = () => page(offset - 3);
  }
  page(0, false);
}

function meetingHints(person, session) {
  const records = state.sessions.filter(row => row.id !== session.id && row.reviewed_at && row.held_on <= session.held_on);
  const last = records[0];
  const pending = records.flatMap(row => row.actions).filter(action => !action.done);
  const { leaders } = assessNeeds(person);
  const hint = (label, content) => '<details><summary>' + label + '</summary><div>' + content + '</div></details>';
  return '<aside class="prompts" aria-label="面談のヒント">'
    + (last ? hint('前回の要点と問い', '<small>' + dateText(last.held_on) + '</small>'
      + [last.summary, last.communication_review].filter(Boolean).map(text => '<p>' + esc(text) + '</p>').join('')) : '')
    + (pending.length ? hint('ふたりの約束　' + pending.length + '件', pending.map(item =>
      '<p><strong>' + esc(roles[item.role]) + (item.due ? ' ・ ' + dateText(item.due) + 'まで' : '')
      + '</strong>' + esc(item.text) + '</p>').join('')) : '')
    + (leaders.length || person.communication_note ? hint('声かけのヒント',
      (person.communication_note ? '<p><strong>本人の希望</strong>' + esc(person.communication_note) + '</p>' : '')
      + leaders.map(need => '<p><strong>' + esc(need.label) + ' ・ ' + esc(need.plain) + '</strong>' + esc(need.meeting) + '</p>').join('')) : '')
    + '</aside>';
}


function personView(person, sessions) {
  const confirmed = sessions.filter(session => session.reviewed_at);
  const latest = confirmed[0];

  const assessment = assessNeeds(person);
  const allActions = confirmed.flatMap(session => session.actions.map(action => ({ action, session })));
  const pending = allActions.filter(({ action }) => !action.done);
  const done = allActions.filter(({ action }) => action.done);
  const actionList = entries => entries.map(({ action, session }) => showAction(action, session)).join('');
  const drafts = sessions.filter(row => !row.reviewed_at || reviewLabels[row.review_state]);
  const start = '<button class="button primary" id="new-session">'
    + (assessment.leaders.length ? '面談を始める' : '欲求タイプを入力') + arrow + '</button>';
  shell('<img src="/kasane.svg" alt="KASANE" class="print-only print-brand"><h1 class="print-only">' + esc(person.name) + '</h1>'
    + (drafts.length ? '<div class="resume no-print">' + drafts.slice(0, 2).map(row =>
      '<a href="#session/' + esc(row.id) + '"><span>' + dateText(row.held_on) + '　' + esc(row.title)
      + '</span><strong>' + (reviewLabels[row.review_state] ?? '未確定の面談を開く') + ' ›</strong></a>').join('') + '</div>' : '')
    + '<section class="story no-print"><div id="moment" aria-live="polite"></div>' + figure + '</section>'
    + (confirmed.length ? '<section class="journey no-print"><div class="section-head"><h2>面談のあゆみ <small>'
      + confirmed.length + '回</small></h2><div class="buttons">'
      + (confirmed.length > 3 ? '<button class="icon-button" id="older" aria-label="前の3回">‹</button>'
        + '<button class="icon-button" id="newer" aria-label="次の3回">›</button>' : '')
      + '<a class="text-link" href="#history" id="to-history">履歴一覧 ↓</a></div></div>'
      + '<div class="days" role="group" aria-label="面談日を選択"></div></section>' : '')
    + (person.context ? '<details class="context no-print"><summary>担当・背景</summary><p class="lead-text">' + esc(person.context)
      + '</p></details><p class="lead-text print-only">' + esc(person.context) + '</p>' : '')
    + (latest ? '<div class="overview-grid followup"><section id="recap" class="sheet"></section>'
    + '<section class="sheet"><div class="section-head"><div><h2>次のアクション</h2>'
    + '<p>' + pending.length + '件が未完了</p></div></div><div class="action-list">' + (pending.length ? actionList(pending) : '<p class="muted">未完了のアクションはありません。</p>')
    + (done.length ? '<details class="completed-actions"><summary>完了済み ' + done.length + '件</summary>' + actionList(done) + '</details>' : '')
    + '</div></section></div>' : '')
    + (person.communication_note ? '<section class="preference"><strong>本人が希望する関わり方</strong><p>' + esc(person.communication_note) + '</p></section>' : '')
    + '<div class="overview-grid">' + graph(assessment, person) + guide(assessment) + '</div>'
    + '<section class="sheet history" id="history"><div class="section-head"><h2>面談履歴</h2></div>'
    + (sessions.length ? '<div class="history-list">' + sessions.map(session => '<article><div class="history-row">'
      + '<time datetime="' + esc(session.held_on) + '">' + dateText(session.held_on) + '</time>'
      + '<a href="#session/' + esc(session.id) + '">' + esc(session.title) + '</a>'
      + '<span>' + esc(reviewLabels[session.review_state] || (session.reviewed_at
        ? session.actions.filter(action => !action.done).length + '件未完了' : '未確定')) + '</span><span aria-hidden="true">›</span></div>'
      + (session.reviewed_at ? '<p class="print-only body-text">' + esc(session.summary || '要点は未入力です。') + '</p>'
        + '<ul class="print-only">' + session.actions.map(action => '<li>' + esc(roles[action.role]) + ' · ' + esc(action.text)
          + (action.due ? ' · ' + dateText(action.due) + 'まで' : '') + (action.done ? ' · 完了' : ' · 未完了') + '</li>').join('') + '</ul>' : '')
      + '</article>').join('')
      + '</div>' : '<p class="muted">最初の面談を作成すると、ここに記録が並びます。</p>') + '</section>'
    + '<button class="plain-button delete-link no-print" id="delete-person">メンティーを削除</button>', { person, action: start, count: confirmed.length });
  bindStory(confirmed, assessment, drafts);
  $('#to-history')?.addEventListener('click', e => {
    e.preventDefault();
    $('#history').scrollIntoView({ block: 'start' });
    $('#history a')?.focus({ preventScroll: true });
  });
  $('#edit-person').onclick = () => editPerson(person);
  $('#edit-ratings').onclick = () => editRatings(person);
  $('#new-session').onclick = () => newSession(person);
  $('#print').onclick = () => window.print();
  $('#guide-select')?.addEventListener('change', event => {
    state.need = event.target.value;
    $('#guide-content').innerHTML = guideContent(assessment.scores.find(score => score.label === state.need));
  });
  $('#delete-person')?.addEventListener('click', () => showDialog('メンティーを削除',
    '<p>' + esc(person.name) + 'さんのプロフィールと面談記録 ' + sessions.length
      + '件を削除します。録音、文字起こし、下書き、アクション、処理料金も削除されます。</p>'
      + '<p>削除したデータは元に戻せません。</p>', 'すべて削除', async () => {
      const result = await api('/mentees/' + person.id, 'DELETE');
      await refreshPeople();
      move('');
      notify(result?.deleting ? 'メンティーと関連データの削除を開始しました。' : 'メンティーと関連データを削除しました。');
    }, { danger: true }));

  app.querySelectorAll('[data-action]').forEach(checkbox => {
    checkbox.onchange = async () => {
      const checked = checkbox.checked;
      const session = sessions.find(row => row.id === checkbox.dataset.session);
      checkbox.disabled = true;
      try {
        await api('/sessions/' + session.id + '/actions/' + checkbox.dataset.action, 'PATCH',
          { done: checked, version: session.version });
        await renderRoute();
        notify(checked ? '完了にしました。' : '未完了に戻しました。');
      } catch (error) {
        checkbox.checked = !checked;
        checkbox.disabled = false;
        notify(error.message, true);
      }
    };
  });
}

const reviewLabels = { queued: '下書き作成中', working: '下書き作成中', ready: '下書きを確認', failed: '処理が停止' };

function actionEditor(action, evidence = '') {
  const suggested = action.source === 'suggestion';
  return '<div class="action-entry">'
    + (suggested ? '<label class="inline-check"><input type="checkbox" data-adopt>この案を採用</label>' : '')
    + '<div class="action-editor" data-edit-action="' + esc(action.id) + '"'
    + (action.speaker ? ' data-action-speaker="' + esc(action.speaker) + '"' : '')
    + '><select data-role aria-label="担当">'
    + (!action.role || suggested ? '<option value="">担当を選ぶ</option>' : '')
    + Object.entries(roles).map(([value, label]) => '<option value="' + value + '"'
      + (action.role === value ? ' selected' : '') + '>' + esc(label) + '</option>').join('')
    + '</select><textarea data-text aria-label="アクション" rows="1" maxlength="1200" placeholder="具体的な行動">' + esc(action.text) + '</textarea>'
    + '<input data-due type="date" aria-label="期限" value="' + esc(action.due) + '">'
    + '<label class="inline-check"><input type="checkbox" data-done' + (action.done ? ' checked' : '') + '>完了</label>'
    + '<button type="button" class="icon-button" data-remove-action aria-label="アクションを削除">×</button></div>'
    + evidence + '</div>';
}

const newAction = (role, text = '') => ({ id: crypto.randomUUID(), role, text, due: null, done: false });
const timecode = value => String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(Math.floor(value % 60)).padStart(2, '0');
const speakerLabel = speaker => speaker === '?' ? '話者不明' : '話者 ' + (Number(speaker) + 1);

function speakerSelectors(session, evidence = () => '', automatic = false) {
  const speakers = [...new Set(session.segments.map(item => item.speaker))].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
  return '<div class="speaker-map">' + speakers.filter(speaker => !automatic || speaker !== '?')
    .map(speaker => '<label><span>' + esc(speakerLabel(speaker)) + '</span>' + evidence(speaker)
    + '<select data-speaker-role="' + esc(speaker) + '"><option value="">判別できない</option>'
    + Object.entries(roles).map(([value, label]) => '<option value="' + value + '"'
      + (session.speaker_roles[speaker] === value ? ' selected' : '') + '>' + esc(label) + '</option>').join('')
    + '</select></label>').join('') + '</div>';
}

function transcriptEditor(session, includeRoles = true) {
  const speakers = [...new Set(session.segments.map(item => item.speaker))];
  return (includeRoles ? speakerSelectors(session) : '') + '<div id="segments">'
    + session.segments.map(segment => segmentEditor(segment, speakers)).join('') + '</div>'
    + '<button type="button" class="button small" id="add-segment">＋ 発言を追加</button>';
}

function segmentEditor(item, speakers) {
  return '<div class="segment" data-start="' + esc(item.start) + '" data-end="' + esc(item.end) + '">'
    + '<span class="segment-time">' + esc(timecode(item.start)) + '</span>'
    + '<select data-speaker aria-label="発言者">' + [...new Set([...speakers, '0', '1', '?'])].map(speaker =>
      '<option value="' + esc(speaker) + '"' + (item.speaker === speaker ? ' selected' : '') + '>'
      + esc(speakerLabel(speaker)) + '</option>').join('') + '</select>'
    + '<textarea data-segment-text aria-label="発言内容" maxlength="10000" rows="2">' + esc(item.text) + '</textarea>'
    + '<button type="button" class="icon-button" data-remove-segment aria-label="発言を削除">×</button></div>';
}

function editingStatus(message) {
  const element = $('#editing-status');
  if (element) element.textContent = message;
}

function markDirty() {
  state.dirty = true;
  editingStatus('保存していない変更');
}

function noteFor(key, draft, mapping) {
  if (key === 'summary') return draft.summary;
  const role = key === 'mentor_review' ? 'mentor' : 'mentee';
  const speaker = Object.keys(mapping).find(key => mapping[key] === role);
  return draft.participants[speaker]?.[key];
}

function quotes(segments, numbers = []) {
  const lines = numbers.map(index => segments[index - 1]).filter(Boolean)
    .map(segment => '<li><time>' + timecode(segment.start) + '</time> ' + esc(segment.text.slice(0, 240)) + '</li>');
  return lines.length ? '<details class="evidence"><summary>発言の根拠</summary><ul>' + lines.join('') + '</ul></details>' : '';
}

const usdText = nanos => nanos > 0 && nanos < 10_000 ? '$0.00001未満'
  : '$' + (nanos / 1_000_000_000).toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
const yenText = amount => {
  if (amount > 0 && amount < 0.01) return '0.01円未満';
  const value = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: amount < 1 ? 2 : 0 }).format(amount);
  return '約' + value + '円';
};

function costDetails(cost, session) {
  const showQuote = cost.quote && !session.audio_key;
  const quote = showQuote ? '<p>30分の処理目安 <strong>' + yenText(cost.quote.jpy) + '</strong></p>' : '';
  if (!cost.attempts) {
    const history = session.reviewed_at || session.review_state === 'ready' || session.review_state === 'failed';
    if (history) return quote + '<p>この面談の料金 <span>利用量の記録なし</span></p>';
    return quote;
  }
  const breakdown = [
    ['文字起こし・話者分離（Deepgram）', cost.parts.deepgram],
    ['下書き作成（OpenAI）', cost.parts.openai],
  ].map(([label, part]) => {
    const amount = part.usdNanos === null ? (part.attempts ? '未取得' : '利用記録なし')
      : yenText(part.jpy) + '（' + usdText(part.usdNanos) + '）';
    const remaining = part.unpriced && part.usdNanos !== null ? '・一部未取得' : '';
    const duration = part.audioSeconds === null || part.audioSeconds === undefined ? ''
      : '・処理音声 ' + timecode(part.audioSeconds);
    return '<div><dt>' + label + '</dt><dd>' + amount + remaining
      + (part.attempts ? '<small>' + part.attempts + '回' + duration + '</small>' : '') + '</dd></div>';
  }).join('');
  const basis = cost.exchangeRates.map(rate => esc(rate.date) + ' 1 USD ≈ ' + esc(rate.rate) + '円').join(' ／ ');
  const total = cost.usdNanos === null ? '利用額を取得できず' : yenText(cost.jpy);
  return quote + '<details><summary>この面談の処理料金 <strong>' + total + '</strong>'
    + (cost.unpriced > 0 && cost.usdNanos !== null ? '<span>一部未取得</span>' : '') + '</summary>'
    + '<dl>' + breakdown + '</dl>'
    + '<small>' + (cost.usdNanos === null ? '' : '取得済みの合計 ' + usdText(cost.usdNanos) + '。')
    + (basis ? '円換算 ' + basis + '。' : '') + '税・クレジット適用前の概算。</small></details>';
}

function sessionView(session, person, { manual = false, justConfirmed = false } = {}) {
  const count = state.sessions.filter(row => row.reviewed_at && row.id !== session.id).length;
  const base = '/sessions/' + session.id;
  const draft = session.review_state === 'ready' ? session.review_draft : null;
  const processing = ['queued', 'working'].includes(session.review_state);
  const editable = !processing && (draft || session.reviewed_at || manual);
  const studio = !editable && !processing && !session.audio_key;
  const roleCheck = draft && Object.keys(draft.speaker_roles).length < 2;
  const transcript = draft ? { segments: session.review_segments, speaker_roles: draft.speaker_roles } : session;
  const evidence = numbers => quotes(transcript.segments, numbers);
  const reviewField = (key, hint) => {
    const note = draft ? noteFor(key, draft, transcript.speaker_roles) : null;
    const value = session[key] || note?.text || '';
    return '<div class="review-field">' + field(sessionFields[key], key, value, {
      type: 'textarea', hint: draft ? undefined : hint,
    }) + '<div data-field-evidence="' + key + '">'
      + (draft && !session[key] ? evidence(note?.sources) : '') + '</div>'
      + (draft ? '<small class="muted" data-missing="' + key + '"' + (value ? ' hidden' : '')
        + '>発言から確認できず</small>' : '') + '</div>';
  };
  const renderAction = (item, source) => {
    const role = transcript.speaker_roles[item.speaker] || '';
    return actionEditor({ ...newAction(role, item.text), speaker: item.speaker, due: item.due, source }, evidence(item.sources));
  };
  const renderRoleExample = speaker => {
    const examples = draft.role_sources.map(n => transcript.segments[n - 1]).filter(item => item?.speaker === speaker);
    const example = examples[0] ?? transcript.segments.find(item => item.speaker === speaker && item.text.length >= 8)
      ?? transcript.segments.find(item => item.speaker === speaker);
    return example ? '<small>' + timecode(example.start) + ' ' + esc(example.text.slice(0, 140)) + '</small>' : '';
  };
  const roleFields = draft ? '<div class="review-roles">'
    + speakerSelectors(transcript, renderRoleExample, true)
    + (roleCheck ? '<label class="inline-check"><input type="checkbox" id="role-unknown">発言から役割を判別できない</label>' : '')
    + '</div>' : '';
  let updating = false;
  shell('<div class="page-head session-head"><div><p class="crumb"><a href="#mentee/' + esc(person.id) + '">'
    + esc(person.name) + 'さん</a><span aria-hidden="true"> / </span>' + dateText(session.held_on) + '</p><h1 id="session-heading">' + esc(session.title) + '</h1></div>'
    + '<div class="buttons"><span class="save-status" id="editing-status" aria-live="polite"></span>'
    + (editable ? '<button class="button primary" id="save-session" form="session-form" type="submit">'
      + (draft || !session.reviewed_at ? '面談記録を確定' : '変更を保存') + '</button>' : '') + '</div></div>'
    + '<form id="session-form" class="session-form' + (studio ? ' studio' : '') + '">'
    + (justConfirmed ? '<div class="confirmed-note" role="status"><div><strong>面談記録を確定しました</strong>'
      + '<a class="text-link" href="#mentee/' + esc(person.id) + '">全' + (count + 1) + '回の面談を振り返る ' + arrow + '</a></div>'
      + figure + '</div>' : '')
    + (draft ? '<div class="review-note" role="status"><strong>下書きを確認</strong><span>必要な箇所だけ修正して、確定してください。</span></div>' : '')
    + (editable ? '<div class="record-tools"><details class="session-details"><summary>面談情報</summary><div class="form-grid">'
      + field('タイトル', 'title', session.title, { required: true, max: 120 })
      + field('面談日', 'held_on', session.held_on, { type: 'date', required: true }) + '</div></details>'
      + '<details class="session-details playback"><summary>' + (session.audio_key ? '録音を確認' : '録音を追加') + '</summary>'
      + '<div id="recording"></div></details><div id="processing-cost" class="processing-cost" hidden></div></div>'
    : '<section class="audio-sheet' + (studio ? '' : ' sheet') + '"><div class="audio-content">'
      + (studio ? '' : '<h2>録音</h2>') + '<div id="processing-cost" class="processing-cost" hidden></div><div id="recording"></div></div>'
      + (studio ? figure : '') + '</section>')
    + (studio ? meetingHints(person, session) : '')
    + (processing ? '<div class="review-status" role="status"><strong>下書きを作成しています</strong><p>画面を閉じても処理は続きます。面談履歴から下書きを開けます。</p></div>' : '')
    + (session.review_error && session.review_state === 'failed'
      ? '<div class="review-status"><strong>処理が停止しました</strong><p>' + esc(session.review_error) + '</p></div>' : '')
    + (!editable && !processing ? '<div class="buttons"><button type="button" class="plain-button" id="manual-editor" data-idle-only>手入力で記録する</button></div>' : '')
    + (editable ? (roleCheck ? '<section class="sheet"><div class="section-head"><h2>発言者の役割を確認</h2></div>'
      + roleFields + '</section>' : '')
    + '<section class="sheet"><div class="section-head"><h2>面談の振り返り</h2>'
    + (!draft && state.me.drafts ? '<button type="button" class="button small" id="draft">文字起こしから下書きを作成</button>' : '') + '</div>'
    + reviewField('summary')
    + '<div class="form-grid">'
    + reviewField('situation', '本人の言葉や、確認できた出来事を記録します。')
    + reviewField('goal') + reviewField('options') + reviewField('will') + '</div></section>'
    + '<section class="sheet"><div class="section-head"><div><h2>次のアクション</h2>'
    + (draft?.agreed.length ? '<p>会話で合意した行動</p>' : '') + '</div>'
    + '<div class="buttons"><button class="button small" type="button" data-add-role="mentee">＋ メンティー</button>'
    + '<button class="button small" type="button" data-add-role="mentor">＋ メンター</button></div></div>'
    + '<div id="edit-actions">' + session.actions.map(action => actionEditor(action)).join('')
    + (draft ? draft.agreed.filter(item => !session.actions.some(action => action.text === item.text
      && action.role === transcript.speaker_roles[item.speaker])).map(item => renderAction(item, 'agreed')).join('') : '')
    + '</div>'
    + (draft?.suggestions.length ? '<div class="review-suggestions"><h3>システムの提案</h3>'
      + '<p class="muted">採用した行動案は、記録を確定すると次回のタスクに加わります。</p>'
      + draft.suggestions.map(item => renderAction(item, 'suggestion')).join('') + '</div>' : '') + '</section>'
    + '<section class="sheet"><div class="section-head"><h2>次回に向けて</h2></div>'
    + reviewField('communication_review', 'どんな言葉が届いたか、本人に次回確認したいことは何か。')
    + reviewField('mentor_review', '傾聴、本人の考えを引き出す問い、行動と支援の合意について、続けることと次に試すこと。') + '</section>'
    + '<details class="sheet session-details"><summary>文字起こし</summary>'
    + (draft && !roleCheck ? roleFields : '') + '<div id="transcript">' + transcriptEditor(transcript, !draft) + '</div></details>' : '')
    + '<button type="button" class="plain-button delete-link" id="delete-session" data-idle-only>面談記録を削除</button></form>', { person, meeting: true, count });
  if (justConfirmed) turnFigure(count + 1);

  const form = $('#session-form');
  const saveButton = $('#save-session');
  const costPanel = $('#processing-cost', form);
  const playback = $('.playback', form);
  playback?.addEventListener('toggle', () => {
    if (playback.open) return;
    if (media.working()) playback.open = true;
    else $('audio', playback)?.pause();
  });
  async function loadCosts() {
    try {
      const costs = await api(base + '/cost');
      if (!costPanel.isConnected) return;
      const open = $('details', costPanel)?.open;
      costPanel.innerHTML = costDetails(costs, session);
      costPanel.hidden = !costPanel.innerHTML;
      if (open && $('details', costPanel)) $('details', costPanel).open = true;
    } catch {
      if (!costPanel.isConnected) return;
      costPanel.hidden = false;
      costPanel.textContent = '処理料金を読み込めませんでした。';
    }
  }
  loadCosts();
  function refresh(updated) {
    if (!form.isConnected) return;
    state.session = updated;
    state.dirty = false;
    window.scrollTo(0, 0);
    sessionView(updated, person, { justConfirmed: !session.reviewed_at && Boolean(updated.reviewed_at) });
  }
  $('#manual-editor')?.addEventListener('click', () => {
    if (!media.working()) sessionView(session, person, { manual: true });
  });
  function addAction(item) {
    $('#edit-actions').insertAdjacentHTML('beforeend', actionEditor(item));
    markDirty();
  }

  function bindTranscript() {
    if (!$('#add-segment')) return;
    $('#add-segment').onclick = () => {
      const existing = [...form.querySelectorAll('[data-speaker-role]')].map(select => select.dataset.speakerRole);
      const speakers = [...new Set([...existing, '0', '1', '?'])];
      if (!existing.length && !draft) {
        const container = $('.speaker-map', form);
        const starter = { ...state.session, segments: speakers.map(speaker => ({ speaker, text: '', start: 0, end: 0 })) };
        const temporary = document.createElement('div');
        temporary.innerHTML = transcriptEditor(starter);
        container.replaceWith($('.speaker-map', temporary));
      }
      $('#segments').insertAdjacentHTML('beforeend', segmentEditor({ speaker: '?', start: 0, end: 0, text: '' }, speakers));
      $('#segments').lastElementChild.querySelector('textarea').focus();
      markDirty();
    };
  }
  bindTranscript();

  function speakerRoles() {
    return Object.fromEntries([...form.querySelectorAll('[data-speaker-role]')]
      .filter(select => select.value).map(select => [select.dataset.speakerRole, select.value]));
  }

  if (draft) form.addEventListener('change', event => {
    if (!event.target.matches('[data-speaker-role]')) return;
    const selected = event.target;
    form.querySelectorAll('[data-speaker-role]').forEach(other => {
      if (other !== selected && selected.value && other.value === selected.value) other.value = '';
    });
    const mapping = speakerRoles();
    for (const key of Object.keys(sessionFields).filter(key => key !== 'summary')) {
      const field = form.elements[key];
      if (field.dataset.edited || session[key]) continue;
      const note = noteFor(key, draft, mapping);
      field.value = note?.text || '';
      $('[data-field-evidence="' + key + '"]', form).innerHTML = evidence(note?.sources);
      $('[data-missing="' + key + '"]', form).hidden = Boolean(field.value);
    }
    form.querySelectorAll('[data-action-speaker]').forEach(row => {
      const role = $('[data-role]', row);
      if (role.dataset.edited) return;
      const value = mapping[row.dataset.actionSpeaker] || '';
      if (!value && ![...role.options].some(option => option.value === '')) role.insertAdjacentHTML('afterbegin', '<option value="">担当を選ぶ</option>');
      role.value = value;
    });
  });

  function readSession() {
    const fields = Object.fromEntries(['title', 'held_on', ...Object.keys(sessionFields)].map(key => [key, form.elements[key].value]));
    const actions = [...form.querySelectorAll('[data-edit-action]')].filter(row => {
      const adopt = $('[data-adopt]', row.parentElement);
      return !adopt || adopt.checked;
    }).map(row => ({
      id: row.dataset.editAction,
      role: $('[data-role]', row).value,
      text: $('[data-text]', row).value.trim(),
      due: $('[data-due]', row).value || null,
      done: $('[data-done]', row).checked,
    })).filter(item => item.text);
    const segments = [...form.querySelectorAll('.segment')].map(row => ({
      speaker: $('[data-speaker]', row).value,
      text: $('[data-segment-text]', row).value,
      start: Number(row.dataset.start),
      end: Number(row.dataset.end),
    }));
    return { ...fields, actions, segments, speaker_roles: speakerRoles(), version: state.session.version };
  }

  async function save() {
    if (updating) throw new Error('変更を保存しています。');
    if (!form.reportValidity()) throw new Error('面談日とタイトルを確認してください。');
    updating = true;
    try {
      const update = readSession();
      if (roleCheck && Object.keys(update.speaker_roles).length < 2 && !$('#role-unknown').checked) {
        $('#role-unknown').focus();
        throw new Error('話者の役割を確認してください。判別できない場合はチェックを入れてください。');
      }
      if (update.actions.some(action => !action.role)) throw new Error('保存するアクションの担当を選んでください。');
      const saved = draft ? await api(base + '/review/confirm', 'POST', { ...update, review_run: session.review_run })
        : await api(base, 'PATCH', update);
      if (!form.isConnected) return saved;
      if (draft || !session.reviewed_at) {
        refresh(saved);
        return saved;
      }
      state.session = saved;
      state.dirty = JSON.stringify({ ...readSession(), version: update.version }) !== JSON.stringify(update);
      $('#session-heading').textContent = saved.title;
      $('.session-head .crumb').lastChild.textContent = dateText(saved.held_on);
      editingStatus(state.dirty ? '保存していない変更' : '保存済み');
      return saved;
    } finally {
      updating = false;
    }
  }

  const media = recordingControls({
    element: $('#recording'), base, api, esc, notify, busy, me: state.me,
    getSession: () => state.session,
    setSession: refresh,
    beforeChange: () => {
      if (!form.isConnected || currentHash() !== renderedHash) throw new Error('面談を開いてから操作してください。');
      if (state.dirty || updating) throw new Error('入力した変更を先に保存するか、ページを開き直してください。');
    },
  });
  if (processing) {
    async function poll() {
      if (!form.isConnected) return;
      try {
        const status = await api(base + '/review');
        if (!['queued', 'working'].includes(status.review_state)) return refresh(await api(base));
      } catch (error) {
        if (error.status === 401 || error.status === 404) {
          if (form.isConnected) renderRoute();
          return;
        }
      }
      if (form.isConnected) setTimeout(poll, 3000);
    }
    setTimeout(poll, 1800);
  }
  state.leave = () => media.preventLeaving() || updating;
  form.oninput = event => {
    if (event.target.closest('#recording')) return;
    if (draft && (Object.hasOwn(sessionFields, event.target.name) || event.target.matches('[data-role]'))) {
      event.target.dataset.edited = 'true';
      const missing = $('[data-missing="' + event.target.name + '"]', form);
      if (missing) missing.hidden = Boolean(event.target.value);
    }
    markDirty();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!saveButton) return;
    busy(saveButton, async () => {
      if (media.working()) throw new Error('録音の処理が終わってから保存してください。');
      await save();
      if (session.reviewed_at) notify('面談記録を保存しました。');
    });
  };
  form.onclick = event => {
    const add = event.target.closest('[data-add-role]');
    if (add) {
      addAction(newAction(add.dataset.addRole));
      $('#edit-actions').lastElementChild.querySelector('[data-text]').focus();
    }
    const remove = event.target.closest('[data-remove-action], [data-remove-segment]');
    if (remove) {
      remove.closest('.action-entry, .segment').remove();
      markDirty();
    }
  };

  $('#draft')?.addEventListener('click', event => busy(event.currentTarget, async () => {
    if (media.working()) throw new Error('録音の処理が終わってから実行してください。');
    if (!readSession().segments.some(item => item.text.trim())) throw new Error('先に文字起こしを入力してください。');
    if (!confirm('文字起こしを OpenAI に送信して、下書きを作成しますか？')) return;
    if (state.dirty) await save();
    const draft = await api(base + '/draft', 'POST', { approved: true }).finally(loadCosts);
    if (!form.isConnected) return;
    const fields = Object.entries(sessionFields).filter(([key]) => draft[key]?.trim());
    const actions = (draft.actions ?? []).filter(item => item.text?.trim() && Object.hasOwn(roles, item.role));
    showDialog('振り返りの下書き',
      '<p class="muted">今回の発言に照らして内容を確認し、取り込みたい項目を選んでください。選んだ項目は現在の入力に上書きします。</p>'
      + fields.map(([key, label]) => '<label class="draft-option"><input type="checkbox" name="' + key + '"'
        + (form.elements[key].value ? '' : ' checked') + '><span><strong>' + esc(label) + '</strong><span class="body-text">' + esc(draft[key]) + '</span></span></label>').join('')
      + actions.map((action, index) => '<label class="draft-option"><input type="checkbox" name="action-' + index + '"><span>'
        + '<strong>' + esc(roles[action.role]) + 'のアクション</strong><span class="body-text">' + esc(action.text) + '</span></span></label>').join(''),
      '選んだ項目を取り込む', async data => {
        for (const [key] of fields) {
          if (!data.has(key)) continue;
          form.elements[key].value = draft[key].slice(0, 12000);
          markDirty();
        }
        actions.forEach((action, index) => {
          if (data.has('action-' + index)) addAction(newAction(action.role, action.text.slice(0, 1200)));
        });
      }, { wide: true });
  }));
  $('#delete-session').onclick = () => {
    if (media.working()) return notify('録音の処理が終わってから削除してください。', true);
    showDialog('面談記録を削除', '<p>録音と文字起こしを含む、この面談の記録を削除します。</p>',
      '削除', async () => {
        await api(base, 'DELETE');
        state.dirty = false;
        state.leave = null;
        move('mentee/' + person.id);
        notify('面談記録を削除しました。');
      }, { danger: true });
  };
}

let renderedHash = '';
async function renderRoute() {
  if (!state.me) return;
  const hash = currentHash();
  if (hash !== renderedHash && ((state.dirty && !confirm('保存していない変更を破棄しますか？')) || state.leave?.())) {
    history.replaceState(null, '', renderedHash ? '#' + renderedHash : location.pathname);
    return;
  }
  if (hash === renderedHash && $('#recording')?.dataset.busy === 'true') return;
  const view = ++activeView;
  const [kind, id] = hash.split('/');
  try {
    if (kind === 'mentee' && id) {
      const { mentee, sessions } = await api('/mentees/' + encodeURIComponent(id));
      if (view !== activeView) return;
      if (state.person?.id !== mentee.id) state.need = null;
      state.person = mentee;
      personView(mentee, sessions);
    } else if (kind === 'session' && id) {
      const session = await api('/sessions/' + encodeURIComponent(id));
      if (view !== activeView) return;
      const { mentee, sessions } = await api('/mentees/' + encodeURIComponent(session.mentee_id));
      if (view !== activeView) return;
      state.person = mentee;
      state.session = session;
      state.sessions = sessions;
      sessionView(session, mentee);
    } else {
      state.person = null;
      state.session = null;
      state.sessions = [];
      const any = state.people.length;
      shell('<section class="home"><div><div class="eyebrow">1on1の記録</div>'
        + '<h1>' + (any ? 'メンティーを選択' : '最初のメンティーを追加') + '</h1>'
        + (any ? directory() : '<p>欲求タイプを入力すると、本人に合った声かけの例を確認できます。</p>')
        + '<button class="button primary" data-person>＋ メンティーを追加</button></div>' + figure + '</section>');
    }
    if (kind !== 'session') {
      state.leave = null;
      state.sessions = [];
      state.session = null;
    }
    state.dirty = false;
    if (renderedHash !== hash) window.scrollTo(0, 0);
    renderedHash = hash;
  } catch (error) {
    if (view !== activeView) return;
    if (error.status === 401) {
      state.me = null;
      showLogin();
      return;
    }
    state.leave = null;
    state.dirty = false;
    shell('<section class="empty-main"><h1>記録を開けませんでした</h1><p>' + esc(error.message) + '</p>'
      + '<a class="button" href="#">メンティー一覧へ</a></section>');
  }
}

async function boot() {
  try {
    state.me = await api('/me');
    await refreshPeople();
    await renderRoute();
  } catch (error) {
    state.me = null;
    showLogin();
    if (error.status !== 401) notify(error.message, true);
  }
}

document.addEventListener('click', event => {
  const account = $('.account[open]');
  if (account && !account.contains(event.target)) account.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    const account = $('.account[open]');
    if (account) {
      account.open = false;
      $('summary', account).focus();
    }
  }
});
window.addEventListener('hashchange', renderRoute);
window.addEventListener('beforeunload', event => {
  if (state.dirty || ($('#recording')?.dataset.busy === 'true')) event.preventDefault();
});
boot();
