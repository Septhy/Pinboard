// Every word the app shows, in English and Japanese. Things people type
// (captions, notes, comments, the board name) are never translated.
// To add a phrase: add it to both lists, then use t('key') in the code or
// data-i18n="key" on the page.

const KEY = 'pinboard-lang';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const STR = {
  en: {
    // sign in
    loginBlurb: 'Friends only. Type the board password.',
    demoBanner: 'Demo mode: nothing is shared, it stays in this browser. Type any password to try it.',
    password: 'Password',
    openBoard: 'Open the board',
    whatName: 'What should friends call you?',
    yourName: 'Your name',
    continue: 'Continue',
    signingIn: 'Signing in…',
    wrongPassword: 'That’s not the right password.',
    tooManyTries: 'Too many tries. Wait a few minutes and try again.',
    cantReach: 'Could not reach the board. Check your connection and reload.',
    langButton: '日本語',
    // board
    defaultTitle: 'Our Pinboard',
    boardNameAria: 'Board name, tap to rename',
    nothingPinned: 'Nothing pinned yet.',
    emptyHint1: 'Tap ', addWord: 'Add', emptyHint2: ' below to pin a picture or video!',
    menu: 'Menu',
    renameBoard: 'Rename the board',
    changeMyName: 'Change my name',
    refresh: 'Refresh',
    signOut: 'Sign out',
    langSwitch: '日本語で表示',
    youAre: name => `You’re ${name}`,
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', timeline: 'Timeline', showWhole: 'Show the whole board',
    move: 'Move', note: 'Note', draw: 'Draw', add: 'Add',
    undo: 'Undo my last line',
    penColour: c => `Pen colour ${c}`,
    pens: ['Thin pen', 'Medium pen', 'Thick pen'],
    hint_move: 'Drag to look around · pinch to zoom · tap a picture to resize it, tap a video to play it',
    hint_selected: 'Drag to move · drag a corner or pinch to resize · 💬 to comment',
    hint_note: 'Tap anywhere to stick a note',
    hint_draw: 'Draw with one finger · two fingers to move around',
    hint_line: 'Line selected · 📅 to change its date',
    hint_timeline: 'Pick a time · everything else fades behind',
    // general
    cancel: 'Cancel', save: 'Save', close: 'Close', delete: 'Delete', send: 'Send',
    saving: 'Saving…', working: 'Working…',
    someone: 'someone',
    justNow: 'just now', minAgo: n => `${n} min ago`, hAgo: n => `${n} h ago`, dAgo: n => `${n} d ago`,
    quote: s => `“${s}”`,
    picture: 'Picture', video: 'Video',
    pinnedPicture: 'Pinned picture', pinnedVideo: 'Pinned video',
    pinnedBy: name => `Pinned by ${name}`,
    isMoving: name => `${name} is moving this`,
    // pictures
    deletePicture: 'Delete this picture with its notes and drawings?',
    pictureRemoved: 'Picture removed.',
    couldntSaveMove: e => `Couldn’t save the move: ${e}`,
    cantPlay: 'This phone can’t play that clip. It may be in a format only some phones support.',
    closeVideo: 'Close video',
    // lines
    lineBy: name => `Line by ${name}`,
    deleteLine: 'Delete this line?',
    couldntSaveLine: e => `Couldn’t save that line: ${e}`,
    // notes
    notePh: 'Write your note…',
    pinNote: 'Pin note',
    noteFrom: (name, body) => `Note from ${name}: ${body}`,
    newNotePicture: 'New note on this picture',
    newNoteBoard: 'New note on the board',
    couldntSaveNote: e => `Couldn’t save the note: ${e}`,
    couldntMoveNote: e => `Couldn’t move the note: ${e}`,
    // comments
    commentButton: '💬 Comment',
    commentCount: n => `💬 ${n}`,
    commentsAria: n => plural(n, 'comment', 'comments'),
    closeComments: 'Close comments',
    noComments: 'No comments yet. Say something!',
    commentPh: 'Write a comment…',
    deleteComment: 'Delete your comment?',
    couldntSend: e => `Couldn’t send: ${e}`,
    // adding a picture
    captionOptional: 'Caption (optional)',
    captionPh: 'Say something about it',
    date: 'Date',
    pinIt: 'Pin it',
    pinning: 'Pinning…',
    uploadingVideo: 'Uploading video…',
    pinned: 'Pinned!',
    pinnedOutside: d => `Pinned, dated ${d}: outside the time you’re viewing.`,
    dateFromFile: isVideo => `Date taken, read from the ${isVideo ? 'video' : 'photo'}. Change it if it’s wrong.`,
    noDateInFile: 'No date found in the file, so it uses now. Change it if you like.',
    couldntPrepare: 'Could not prepare that picture.',
    notAPicture: 'That file isn’t a picture this browser can open.',
    clipTooBig: (mb, max) => `That clip is ${mb} MB; the limit is ${max} MB. Try a shorter clip.`,
    couldntRead: 'Could not read that file.',
    demoVideoSmall: 'The demo can only keep clips under 3 MB in this browser. Set up Supabase for real videos.',
    demoFull: 'This browser is out of demo storage space. Delete a picture, or set up Supabase.',
    // dates
    dateTime: 'Date and time',
    dateOf_photo: 'Date of this picture', dateOf_video: 'Date of this video',
    dateOf_note: 'Date of this note', dateOf_stroke: 'Date of this line',
    dateHintPhoto: 'Notes and lines on it follow this date, unless they have their own.',
    dateHintAttached: 'Leave it to follow the picture, or give it its own date.',
    followPicture: 'Follow the picture', usePostingDate: 'Use the posting date',
    datedOutside: d => `Dated ${d}: outside the time you’re viewing.`,
    pickDate: 'Pick a date.',
    // timeline
    timelineScale: 'Timeline scale',
    day: 'Day', week: 'Week', month: 'Month', year: 'Year',
    dates: 'Dates…', all: 'All', from: 'From', to: 'To',
    earlier: 'Earlier', later: 'Later', showEverything: 'Show everything',
    startHandle: 'Start of the time window', endHandle: 'End of the time window',
    everything: 'Everything',
    posts: n => plural(n, 'post', 'posts'),
    weekOf: d => `Week of ${d}`,
    rangeSep: ' – ',
    // renaming
    boardName: 'Board name',
    renameNote: 'Everyone sees the new name straight away.',
    boardRenamed: 'Board renamed.',
    renamedBy: name => `${name} renamed the board.`,
    // problems
    couldntLoad: e => `Couldn’t load the board: ${e}`,
    needsSchema: 'This needs the latest supabase/schema.sql. Run it once in the Supabase SQL Editor.',
  },

  ja: {
    loginBlurb: '友だち専用のボードです。パスワードを入力してください。',
    demoBanner: 'デモモード：何も共有されず、このブラウザにだけ保存されます。好きなパスワードで試せます。',
    password: 'パスワード',
    openBoard: 'ボードを開く',
    whatName: 'みんなから何と呼ばれたい？',
    yourName: 'あなたの名前',
    continue: '次へ',
    signingIn: 'サインイン中…',
    wrongPassword: 'パスワードが違います。',
    tooManyTries: '試行回数が多すぎます。数分待ってからもう一度お試しください。',
    cantReach: 'ボードに接続できません。通信状況を確認して、再読み込みしてください。',
    langButton: 'English',
    defaultTitle: 'みんなのピンボード',
    boardNameAria: 'ボードの名前（タップで変更）',
    nothingPinned: 'まだ何も貼られていません。',
    emptyHint1: '下の', addWord: '追加', emptyHint2: 'をタップして、写真や動画を貼ろう！',
    menu: 'メニュー',
    renameBoard: 'ボードの名前を変える',
    changeMyName: '自分の名前を変える',
    refresh: '更新',
    signOut: 'サインアウト',
    langSwitch: 'Show in English',
    youAre: name => `${name} としてサインイン中`,
    zoomIn: '拡大', zoomOut: '縮小', timeline: 'タイムライン', showWhole: 'ボード全体を表示',
    move: '移動', note: 'メモ', draw: '描く', add: '追加',
    undo: '最後の線を取り消す',
    penColour: c => `ペンの色 ${c}`,
    pens: ['細いペン', '普通のペン', '太いペン'],
    hint_move: 'ドラッグで見回す・ピンチで拡大縮小・写真をタップでサイズ変更、動画をタップで再生',
    hint_selected: 'ドラッグで移動・角をドラッグかピンチでサイズ変更・💬でコメント',
    hint_note: 'タップした場所にメモを貼れます',
    hint_draw: '1本指で描く・2本指で移動',
    hint_line: '線を選択中・📅で日付を変更',
    hint_timeline: '期間を選ぶと、それ以外は後ろに薄く表示されます',
    cancel: 'キャンセル', save: '保存', close: '閉じる', delete: '削除', send: '送信',
    saving: '保存中…', working: '処理中…',
    someone: 'だれか',
    justNow: 'たった今', minAgo: n => `${n}分前`, hAgo: n => `${n}時間前`, dAgo: n => `${n}日前`,
    quote: s => `「${s}」`,
    picture: '写真', video: '動画',
    pinnedPicture: '貼られた写真', pinnedVideo: '貼られた動画',
    pinnedBy: name => `${name} さんが投稿`,
    isMoving: name => `${name} さんが移動中`,
    deletePicture: 'この写真と、そのメモや絵を削除しますか？',
    pictureRemoved: '写真を削除しました。',
    couldntSaveMove: e => `移動を保存できませんでした：${e}`,
    cantPlay: 'このスマホではこの動画を再生できません。一部の端末だけが対応している形式かもしれません。',
    closeVideo: '動画を閉じる',
    lineBy: name => `${name} さんの線`,
    deleteLine: 'この線を削除しますか？',
    couldntSaveLine: e => `線を保存できませんでした：${e}`,
    notePh: 'メモを書く…',
    pinNote: 'メモを貼る',
    noteFrom: (name, body) => `${name} さんのメモ：${body}`,
    newNotePicture: 'この写真に新しいメモ',
    newNoteBoard: 'ボードに新しいメモ',
    couldntSaveNote: e => `メモを保存できませんでした：${e}`,
    couldntMoveNote: e => `メモを移動できませんでした：${e}`,
    commentButton: '💬 コメント',
    commentCount: n => `💬 ${n}`,
    commentsAria: n => `コメント ${n} 件`,
    closeComments: 'コメントを閉じる',
    noComments: 'まだコメントはありません。何か書いてみよう！',
    commentPh: 'コメントを書く…',
    deleteComment: 'このコメントを削除しますか？',
    couldntSend: e => `送信できませんでした：${e}`,
    captionOptional: 'キャプション（任意）',
    captionPh: 'ひとこと添えよう',
    date: '日付',
    pinIt: '貼る',
    pinning: '貼り付け中…',
    uploadingVideo: '動画をアップロード中…',
    pinned: '貼りました！',
    pinnedOutside: d => `貼りました（日付は ${d}。表示中の期間の外です）。`,
    dateFromFile: isVideo => `${isVideo ? '動画' : '写真'}から撮影日を読み取りました。違っていたら変更してください。`,
    noDateInFile: 'ファイルに日付がなかったので、今の日時にしています。変更もできます。',
    couldntPrepare: '写真を準備できませんでした。',
    notAPicture: 'このブラウザでは開けない写真です。',
    clipTooBig: (mb, max) => `この動画は ${mb}MB です。上限は ${max}MB なので、短い動画にしてください。`,
    couldntRead: 'ファイルを読み込めませんでした。',
    demoVideoSmall: 'デモでは 3MB 未満の動画しか保存できません。本番の動画には Supabase を設定してください。',
    demoFull: 'このブラウザのデモ用の保存容量がいっぱいです。写真を削除するか、Supabase を設定してください。',
    dateTime: '日付と時刻',
    dateOf_photo: '写真の日付', dateOf_video: '動画の日付',
    dateOf_note: 'メモの日付', dateOf_stroke: '線の日付',
    dateHintPhoto: 'この写真の上のメモや線は、独自の日付がなければこの日付になります。',
    dateHintAttached: '写真の日付に合わせるか、独自の日付を付けられます。',
    followPicture: '写真に合わせる', usePostingDate: '投稿日にする',
    datedOutside: d => `日付を ${d} にしました（表示中の期間の外です）。`,
    pickDate: '日付を選んでください。',
    timelineScale: 'タイムラインの単位',
    day: '日', week: '週', month: '月', year: '年',
    dates: '日付指定…', all: 'すべて', from: '開始', to: '終了',
    earlier: '前へ', later: '次へ', showEverything: 'すべて表示',
    startHandle: '期間の始まり', endHandle: '期間の終わり',
    everything: 'すべての期間',
    posts: n => `${n} 件`,
    weekOf: d => `${d} からの週`,
    rangeSep: ' 〜 ',
    boardName: 'ボードの名前',
    renameNote: '新しい名前はすぐに全員に表示されます。',
    boardRenamed: 'ボードの名前を変えました。',
    renamedBy: name => `${name} さんがボードの名前を変えました。`,
    couldntLoad: e => `ボードを読み込めませんでした：${e}`,
    needsSchema: 'この機能には最新の supabase/schema.sql が必要です。Supabase の SQL Editor で一度実行してください。',
  },
};

function initial() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'en' || saved === 'ja') return saved;
  } catch { /* fine */ }
  return (navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

export let lang = initial();

export function t(key, ...args) {
  const v = key in STR[lang] ? STR[lang][key] : STR.en[key];
  if (typeof v === 'function') return v(...args);
  return v === undefined ? key : v;
}

// Locale for dates and numbers.
export const loc = () => (lang === 'ja' ? 'ja-JP' : 'en-US');

// Words written into the page itself: data-i18n (text), data-i18n-ph
// (placeholder) and data-i18n-aria (screen-reader label).
export function applyStatic(root = document) {
  document.documentElement.lang = lang;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
  for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
}

export function setLang(l) {
  lang = l === 'ja' ? 'ja' : 'en';
  try { localStorage.setItem(KEY, lang); } catch { /* fine */ }
  applyStatic();
}
