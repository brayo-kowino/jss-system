// Both builders face inward. Mirror the second so the tools share a pivot.
function builder(right) {
  return `
    <g class="${right ? "ws-right" : "ws-left"}" transform="${right ? "translate(520 0) scale(-1 1)" : "translate(0 0)"}">
      <ellipse cx="87" cy="224" rx="46" ry="6" fill="#011735" opacity=".55"/>
      <path d="M71 196v18m31-18v18" stroke="#648dbb" stroke-width="13"/>
      <path d="M56 221q0-15 15-15t15 15zm34 0q0-15 15-15t15 15z" fill="url(#ws-metal)"/>
      <path d="M59 174q-20 5-15 25" fill="none" stroke="#89b1d7" stroke-width="12"/>
      <circle cx="45" cy="198" r="10" fill="url(#ws-gold)"/>
      <rect x="56" y="157" width="62" height="47" rx="18" fill="url(#ws-metal)"/>
      <rect x="67" y="171" width="41" height="24" rx="9" fill="#164776"/>
      <path d="M76 179l11-4 12 4-12 5zm4 4v5q7 4 15 0v-5l-8 3z" fill="var(--color-gold-soft)"/>
      <g class="ws-head">
        <rect x="41" y="105" width="91" height="60" rx="26" fill="url(#ws-metal)"/>
        <rect x="53" y="118" width="73" height="39" rx="18" fill="#082449"/>
        <g class="ws-eyes" fill="#72f5ff">
          <rect x="69" y="127" width="8" height="15" rx="4"/>
          <rect x="104" y="127" width="8" height="15" rx="4"/>
        </g>
        <path d="M86 144q5 6 10 0" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>
        <rect x="36" y="124" width="13" height="23" rx="6" fill="#539bda"/>
        <path d="M44 109a43 37 0 0 1 86 0z" fill="url(#ws-gold)"/>
        <path d="M57 98q4-11 14-14" stroke="#fff2a3" stroke-width="5" stroke-linecap="round" fill="none"/>
        <rect x="80" y="68" width="15" height="37" rx="6" fill="var(--color-gold-soft)"/>
        <rect x="38" y="103" width="101" height="11" rx="5" fill="url(#ws-gold)"/>
      </g>
      <g class="${right ? "ws-tool" : "ws-plug"}">
        <path d="M116 182l22-14" stroke="#89afd1" stroke-width="12"/>
        ${right ? `
          <path d="M137 178l9-37a13 13 0 0 1 0-24l-2 12 8 3 6-11q9 14-3 23l-9 37z" fill="url(#ws-metal)" stroke="#205589" stroke-width="2"/>`
        : `
          <path d="M131 167C107 186 151 233 185 216S210 203 221 195" fill="none" stroke="#4dbaf9" stroke-width="5"/>
          <path d="M149 161h12m-12 8h12" stroke="#fff6b3" stroke-width="4"/>
          <rect x="128" y="154" width="25" height="22" rx="5" fill="#40bffd"/>
          <rect x="146" y="152" width="7" height="26" rx="3" fill="#aaf6ff"/>`}
        <circle cx="133" cy="171" r="11" fill="url(#ws-gold)" stroke="#b67216" stroke-width="1.5"/>
      </g>
    </g>`;
}

export function showWorkspaceLoading(app) {
  const logo = app.querySelector(".login-formside .seal__img");
  app.innerHTML = `
    <div class="workspace-loading" role="status">
      <div class="ws-stage">
        <svg aria-hidden="true" viewBox="0 0 520 256" fill="none">
          <defs>
            <linearGradient id="ws-metal" x2=".3" y2="1">
              <stop stop-color="white"/><stop offset=".6" stop-color="#e2f4ff"/><stop offset="1" stop-color="#8fb8de"/>
            </linearGradient>
            <linearGradient id="ws-gold" x2="0" y2="1">
              <stop stop-color="var(--color-gold-soft)"/><stop offset=".5" stop-color="color-mix(in srgb, var(--color-gold) 65%, #ffda37)"/><stop offset="1" stop-color="var(--color-gold)"/>
            </linearGradient>
          </defs>
          <path d="M14 224h492M86 236h70m180 0h47" stroke="var(--color-primary-700)" opacity=".35"/>
          <path d="M122 63V23h41m194 0h41v40M21 147h18m442 0h18" stroke="var(--color-gold)" stroke-dasharray="4 5" opacity=".55"/>
          <path d="M239 186l-8 30h58l-8-30" fill="#8fb9e1"/>
          <rect x="211" y="214" width="98" height="9" rx="4" fill="url(#ws-metal)"/>
          <rect x="142" y="35" width="236" height="164" rx="16" fill="url(#ws-metal)" stroke="#f2fbff" stroke-width="2"/>
          <rect x="150" y="43" width="220" height="143" rx="10" fill="var(--color-sidebar-bg)"/>
          <circle cx="165" cy="57" r="3" fill="var(--color-gold)"/>
          <circle cx="176" cy="57" r="3" fill="#6ce6fd"/>
          <circle cx="187" cy="57" r="3" fill="#86a6d7"/>
          <path d="M246 57h28" stroke="#6696bf" stroke-width="4" stroke-linecap="round"/>
          <g class="ws-panel">
            <rect x="162" y="72" width="104" height="66" rx="8" fill="#eaf7ff"/>
            <path d="M177 87h27" stroke="#8baed3" stroke-width="5" stroke-linecap="round"/>
            ${[15, 25, 19, 36, 30].map((h,i) => `<rect class="ws-bar" x="${176+i*16}" y="${127-h}" width="10" height="${h}" rx="3" fill="${i===3 ? "var(--color-gold)":"var(--color-primary-600)"}"/>`).join("")}
          </g>
          <g class="ws-panel ws-second">
            <rect x="275" y="72" width="82" height="66" rx="8" fill="#eaf7ff"/>
            <circle cx="316" cy="105" r="19" stroke="#55cbe9" stroke-width="10"/>
            <circle cx="316" cy="105" r="19" stroke="var(--color-primary-700)" stroke-width="10" stroke-dasharray="56 120"/>
            <path d="M316 86a19 19 0 0 1 19 19" stroke="var(--color-gold)" stroke-width="10"/>
          </g>
          <path d="M164 165h39l12-12h36l12 12h90" stroke="#377cb6" stroke-width="4"/>
          <path class="ws-current" d="M164 165h39l12-12h36l12 12h90" stroke="#70f4ff" stroke-width="4" stroke-dasharray="12 24"/>
          ${[164, 353].map(x => `<circle cx="${x}" cy="165" r="11" fill="#062547" stroke="#8cdbff" stroke-width="3"/>
            <circle class="ws-contact" cx="${x}" cy="165" r="6" fill="#71ffec"/>`).join("")}
          ${builder(false)}
          ${builder(true)}
          <path class="ws-sparks" d="M353 117l-10-6m18 0-2-10m10 10 5-8" stroke="var(--color-gold)" stroke-width="4" stroke-linecap="round"/>
          ${[[49,56],[251,13],[481,84],[323,218],[25,115]].map(([x,y],i) => `<path class="ws-star" transform="translate(${x} ${y}) scale(${i%2 ? .6 : 1})" d="M0-10Q1-1 9 0Q1 1 0 10Q-1 1-9 0Q-1-1 0-10" fill="${i%2 ? "var(--color-primary-600)" : "var(--color-gold)"}"/>`).join("")}
        </svg>
        <span class="ws-brand" aria-hidden="true"></span>
      </div>
      <div class="ws-title">Preparing your workspace</div>
      <div class="ws-track" aria-hidden="true"></div>
    </div>`;
  if (logo) app.querySelector(".ws-brand").append(logo);
}
