// The sample Dock. Its words are those of the real one, see extension/src/dock.ts.
/** @typedef {'agent' | 'paused' | 'you'} Control */
/** @type {Record<Control, { title: string, mark?: string, status: string, buttons: Record<string, Control> }>} */
const states = {
  agent: { title: 'Agent', mark: '✦', status: 'Showing you this page', buttons: { 'Take over': 'you', Pause: 'paused' } },
  paused: { title: 'Agent', mark: '✦', status: 'Paused', buttons: { Resume: 'agent' } },
  you: { title: 'You’re in control', status: 'Agent is waiting', buttons: { 'Give back': 'agent' } },
};

/** @param {string} selector */
const find = (selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
const buttons = find('.dock .buttons');
const dockMark = find('.dock .mark');

/** @param {Control} control */
function show(control) {
  const { title, mark, status, buttons: actions } = states[control];
  document.documentElement.dataset.control = control;
  dockMark.hidden = !mark;
  dockMark.textContent = mark ? mark + ' ' : '';
  find('.dock .title').textContent = title;
  find('.dock .status').textContent = status;
  buttons.replaceChildren(...Object.entries(actions).map(([label, next], index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.classList.toggle('main', index === 0);
    button.addEventListener('click', () => {
      show(next);
      find('.dock button').focus();
    });
    return button;
  }));
}

show('agent');
find('.try').hidden = false;

// The browser's own controls cover the Dock in the video until they fade. They come when the video starts, and
// the focus stays on this button, because they do not fade while the video has it.
const video = /** @type {HTMLVideoElement} */ (find('video'));
const play = find('.play');
video.controls = false;
play.hidden = false;
function toggle() {
  // A paused video would show the controls all the time.
  video.controls = video.paused;
  if (video.paused) void video.play();
  else video.pause();
}
play.addEventListener('click', toggle);
video.addEventListener('click', () => { if (!video.controls) toggle(); });
video.addEventListener('play', () => { play.textContent = 'Pause the demo'; });
video.addEventListener('pause', () => { play.textContent = 'Play the demo'; });
