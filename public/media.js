import { sendRecording } from './upload.js';
import { hearStream } from './figure.js';

const maxAudio = 48_000_000;
const maxDuration = 60 * 60 * 1000;
const audioFormats = {
  webm: 'audio/webm', mp4: 'video/mp4', m4a: 'audio/mp4',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac',
};

export function recordingControls({
  element, base, api, esc, notify, busy, me, getSession, setSession, beforeChange,
}) {
  let recorder;
  let stream;
  let startedAt;
  let interval;
  let preview;
  let previewUrl;
  let processing = false;
  let consent = false;
  let finish = false;
  let failed = false;
  let stopListening;
  let uploadId;
  let retry = false;
  let problem = '';
  let uploading = false;

  function prepare(file) {
    preview = file;
    previewUrl = URL.createObjectURL(file);
    uploadId = crypto.randomUUID();
    retry = false;
    problem = '';
  }

  function releasePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview = null;
    retry = false;
    problem = '';
  }

  function setProcessing(value) {
    processing = value;
    element.dataset.busy = String(value || Boolean(recorder) || Boolean(preview));
    element.dataset.live = String(Boolean(recorder));
    const form = element.closest('form');
    for (const item of form.querySelectorAll('[data-idle-only]')) {
      item.inert = element.dataset.busy === 'true';
    }
  }

  function clock() {
    const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const timer = element.querySelector('[data-timer]');
    if (timer) timer.textContent = [Math.floor(seconds / 60), seconds % 60].map(num => String(num).padStart(2, '0')).join(':');
    if (Date.now() - startedAt >= maxDuration && recorder?.state === 'recording') {
      recorder.stop();
      notify('60分に達したため、録音を停止しました。');
    }
  }

  async function upload() {
    if (processing || !preview || !consent) return;
    problem = '';
    try {
      if (preview.size > maxAudio) throw new Error('録音は48 MBまで保存できます。');
      beforeChange();
      uploading = true;
      setProcessing(true);
      render();
      let saved;
      if (retry) {
        const current = await api(base);
        if (current.audio_key) {
          if (!current.audio_key.endsWith('/' + uploadId + '.mp3')) {
            throw new Error('別の録音が保存されています。この音声は端末での試聴のみ可能です。');
          }
          if (current.audio_ready) saved = current;
          else if (!(Date.parse(current.audio_upload_until) <= Date.now())) {
            throw new Error('保存状態を確認中です。画面を開いたまま、少し待ってから再試行してください。');
          }
        }
      }
      if (!saved) {
        retry = true;
        saved = await sendRecording(api, base, preview, {
          'X-Upload-Id': uploadId,
          ...(me.automaticReview ? { 'X-Processing-Consent': 'confirmed' } : {}),
        }, me.splitUploads, percent => {
          const status = element.querySelector('[data-progress]');
          if (status) status.textContent = percent < 100 ? '録音を送信中 ' + percent + '%' : '音声を変換して保存しています';
        });
      }
      releasePreview();
      consent = false;
      setSession(saved);
      notify('録音を保存しました。');
    } catch (error) {
      problem = error instanceof TypeError || error instanceof SyntaxError
        ? '保存を確認できませんでした。通信状況を確認してください。' : error.message;
    } finally {
      uploading = false;
      setProcessing(false);
      render();
    }
  }

  function render() {
    if (!element.isConnected) return;
    const session = getSession();
    const ready = session.audio_ready && new Date(session.audio_expires_at) > new Date();
    const saving = processing ? ' disabled' : '';
    let content;
    if (ready) {
      const expires = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium' })
        .format(new Date(session.audio_expires_at));
      content = '<audio controls preload="metadata" src="/api' + base + '/audio"></audio>'
        + '<p class="muted">削除予定日 ' + esc(expires) + '</p><div class="buttons">'
        + (me.automaticReview && ['idle', 'failed'].includes(session.review_state)
          && (!session.processing_consent_at || session.review_state === 'failed')
          ? '<button type="button" class="button" data-process>' + (session.review_state === 'failed'
            ? '下書き作成を再試行' : 'この録音から下書きを作成') + '</button>' : '')
        + '<button type="button" class="plain-button delete-link" data-delete>録音を削除</button></div>';
    } else if (session.audio_key) {
      content = '<p class="muted">この録音は利用できません。削除してから新しい録音を追加できます。</p>'
        + '<button type="button" class="plain-button delete-link" data-delete>録音を削除</button>';
    } else if (uploading) {
      content = '<div role="status" class="saving"><strong data-progress>録音を保存しています</strong>'
        + '<p>完了するまでこの画面を開いたままにしてください。</p></div>';
    } else if (recorder) {
      content = '<div class="recording-status"><span aria-hidden="true"></span>録音中</div>'
        + '<strong class="clock" data-timer>00:00</strong>'
        + '<div class="buttons"><button type="button" class="button primary" data-stop>'
        + '<span class="stop-mark" aria-hidden="true"></span>終了して' + (me.automaticReview ? '下書きを作成' : '保存') + '</button>'
        + '<button type="button" class="button" data-listen>停止して試聴</button></div>';
    } else if (preview) {
      content = '<h2>' + (retry ? '保存状況の確認' : '送信前の確認') + '</h2>'
        + (problem ? '<p class="form-error" role="alert">' + esc(problem) + '</p>' : '')
        + '<audio controls src="' + esc(previewUrl) + '"></audio>'
        + '<div class="buttons"><button type="button" class="button primary" data-upload>'
        + (retry ? '保存を再試行' : me.automaticReview ? '録音を保存して下書きを作成' : '録音を保存') + '</button>'
        + '<button type="button" class="plain-button" data-discard>この録音を破棄</button></div>';
    } else {
      content = '<h2>録音の準備</h2>'
        + (me.automaticReview
          ? '<p class="muted">音声を Deepgram、文字起こしを OpenAI に送信し、面談の下書きを作成します。</p>'
          : '<p class="muted">文字起こしと下書きの自動処理は未設定です。</p>')
        + '<label class="inline-check consent"><input type="checkbox" data-consent' + (consent ? ' checked' : '') + saving
        + '>参加者全員が録音・保存' + (me.automaticReview ? '・外部送信' : '') + 'に同意しています</label>'
        + '<div class="buttons">'
        + '<button type="button" class="button primary" data-record' + saving + '><span class="record-mark" aria-hidden="true"></span>マイクで録音</button>'
        + '<button type="button" class="button" data-import' + saving + '>ファイルを取り込む</button>'
        + '<input type="file" data-file accept=".webm,.mp4,.m4a,.mp3,.wav,.ogg,.flac" hidden></div>'
        + '<p class="muted limits">録音は60分まで。ファイルは48 MBまで。動画は音声のみ取り込みます。</p>';
    }
    element.innerHTML = content;
    const find = selector => element.querySelector(selector);
    const guard = () => {
      if (!consent) {
        notify('参加者全員の同意を確認してください。', true);
        find('[data-consent]')?.focus();
        return false;
      }
      try { beforeChange(); } catch (error) { notify(error.message, true); return false; }
      return !processing && !recorder && !preview;
    };
    const consentInput = find('[data-consent]');
    if (consentInput) consentInput.onchange = () => { consent = consentInput.checked; };
    const record = find('[data-record]');
    if (record) record.onclick = () => busy(record, async () => {
      if (!guard()) return;
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
        throw new Error('このブラウザでは録音できません。録音ファイルを取り込んでください。');
      }
      setProcessing(true);
      consentInput.disabled = true;
      find('[data-import]').disabled = true;
      finish = failed = false;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg']
          .find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error('このブラウザでは対応する形式で録音できません。');
        recorder = new MediaRecorder(stream, { audioBitsPerSecond: 48_000, mimeType });
        const chunks = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = () => {
          failed = true;
          notify('録音中に問題が発生しました。録音内容を確認してください。', true);
        };
        stream.getAudioTracks()[0]?.addEventListener('ended', () => { failed = true; });
        recorder.onstop = () => {
          clearInterval(interval);
          stream.getTracks().forEach(track => track.stop());
          try { stopListening?.(); } catch { /* Visual cleanup cannot block the recording. */ }
          stopListening = null;
          const file = new Blob(chunks, { type: recorder.mimeType });
          recorder = null;
          if (file.size) prepare(file);
          else notify('音声データを取得できませんでした。', true);
          setProcessing(false);
          if (finish && !failed && file.size) void upload();
          else render();
        };
        recorder.start(1000);
        startedAt = Date.now();
        interval = setInterval(clock, 300);
        stopListening = hearStream(stream);
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        recorder = null;
        throw new Error(error.name === 'NotAllowedError' ? 'ブラウザのマイク利用を許可してください。' : error.message);
      } finally {
        setProcessing(false);
        render();
      }
    });
    function stop(save) {
      if (recorder?.state !== 'recording') return;
      finish = save && Date.now() - startedAt < maxDuration;
      recorder.stop();
      find('[data-stop]').disabled = true;
      find('[data-listen]').disabled = true;
    }
    if (recorder) {
      find('[data-stop]').onclick = () => stop(true);
      find('[data-listen]').onclick = () => stop(false);
    }
    const input = find('[data-file]');
    if (input) input.onchange = () => {
      const file = input.files[0];
      if (!file || !guard()) return;
      const type = audioFormats[file.name.split('.').pop().toLowerCase()];
      if (!type) return notify('対応しているファイル形式を選んでください。', true);
      if (file.size > maxAudio) return notify('48 MB以下のファイルを選んでください。', true);
      if (!file.size) return notify('音声が入っているファイルを選んでください。', true);
      prepare(file.slice(0, file.size, type));
      setProcessing(false);
      render();
    };
    const importButton = find('[data-import]');
    if (importButton) importButton.onclick = () => {
      if (guard()) input.click();
    };
    const discard = find('[data-discard]');
    if (discard) discard.onclick = () => {
      if (!confirm(retry ? '端末の録音を破棄しますか？ 保存先の録音は削除されません。' : '保存していない録音を破棄しますか？')) return;
      releasePreview();
      consent = false;
      setProcessing(false);
      render();
    };
    const save = find('[data-upload]');
    if (save) save.onclick = upload;
    const deleteButton = find('[data-delete]');
    if (deleteButton) deleteButton.onclick = () => busy(deleteButton, async () => {
      if (processing) return;
      beforeChange();
      if (!confirm('保存済みの録音と、処理中または確認前の下書きを削除しますか？')) return;
      setProcessing(true);
      try {
        setSession(await api(base + '/audio', 'DELETE'));
        consent = false;
        notify('録音を削除しました。');
      } finally {
        setProcessing(false);
        render();
      }
    });
    const process = find('[data-process]');
    if (process) process.onclick = () => busy(process, async () => {
      if (processing) return;
      beforeChange();
      if (!session.processing_consent_at && !confirm('参加者全員が、音声を Deepgram に、文字起こしを OpenAI に送信することに同意していますか？')) return;
      setProcessing(true);
      if (deleteButton) deleteButton.disabled = true;
      try {
        setSession(await api(base + '/review', 'POST', { approved: true }));
      } finally {
        setProcessing(false);
        render();
      }
    });
  }

  render();
  return {
    working: () => processing || Boolean(recorder) || Boolean(preview),
    preventLeaving() {
      if (processing || recorder) {
        notify('録音・処理が終わってから移動してください。', true);
        return true;
      }
      if (preview && !confirm('保存していない録音を破棄しますか？')) return true;
      releasePreview();
      setProcessing(false);
      return false;
    },
  };
}
