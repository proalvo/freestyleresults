// Launcher window logic (runs in the sandboxed renderer).
const $ = (id) => document.getElementById(id);

const portInput = $('port');
const launchBtn = $('launch');

function render(state) {
  $('app-name').textContent = state.name;
  $('app-version').textContent = `Version ${state.version}`;
  $('language').textContent = state.language;
  portInput.value = state.port;
  $('address').value = state.address;
  $('app-data').textContent = state.appData || '';
  launchBtn.disabled = !state.address;

  const error = $('error');
  error.textContent = state.error || '';
  error.hidden = !state.error;
  portInput.classList.toggle('invalid', Boolean(state.error));
}

async function applyPort() {
  const state = await window.launcher.setPort(portInput.value.trim());
  render(state);
}

portInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); portInput.blur(); }
});
portInput.addEventListener('change', applyPort);

launchBtn.addEventListener('click', () => window.launcher.openUi());
$('quit').addEventListener('click', () => window.launcher.quit());

window.launcher.getState().then(render);
