// About: what FreestyleResults does, and who to contact.
import { t } from '../i18n.js';
import { esc } from '../util.js';

const CONTACT = { name: 'Kari Nykänen', email: 'k_nykanen@hotmail.com' };

// Main features, in the order of the menu. Each has about.f.<key>.title / .text.
const FEATURES = ['results', 'competitions', 'athletes', 'rules', 'judging', 'streaming', 'printing', 'website'];

export function render({ el }) {
  const features = FEATURES.map((k) => `
      <li>
        <strong>${esc(t(`about.f.${k}.title`))}</strong>
        <span> – ${esc(t(`about.f.${k}.text`))}</span>
      </li>`).join('');

  el.innerHTML = `
    <div class="about-page">
      <div class="page-head"><h1>${esc(t('about.title'))}</h1></div>
      <p class="hint about-lead">${esc(t('about.lead'))}</p>

      <section class="card about-card" aria-labelledby="about-features">
        <h2 id="about-features">${esc(t('about.featuresTitle'))}</h2>
        <ul class="about-features">${features}
        </ul>
      </section>

      <section class="card about-card" aria-labelledby="about-contact">
        <h2 id="about-contact">${esc(t('about.contactTitle'))}</h2>
        <p>${esc(t('about.contactText'))}</p>
        <p>
          <strong>${esc(CONTACT.name)}</strong><br>
          <a href="mailto:${esc(CONTACT.email)}">${esc(CONTACT.email)}</a>
        </p>
      </section>
    </div>`;
}
