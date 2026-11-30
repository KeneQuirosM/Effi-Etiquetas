/* Decoración de temporada del generador de etiquetas (solo pantalla, ver
 * navidad.css / halloween.css). El coordinador elige el tema en
 * Configuración (clave decoracion_tema en /api/config, aplica a todos):
 * 'auto' (por fecha), 'halloween', 'navidad' o 'ninguna'. index.js lo carga
 * y llama a aplicarDecoracion(); aquí se aplica de inmediato el último valor
 * guardado en localStorage para que no parpadee al recargar. Todo el HTML que
 * se inserta es estático, sin datos de usuario. */
const TEMAS_DECORACION = ['navidad', 'halloween'];

function temaDecoracionPorFecha(fecha = new Date()) {
  const mes = fecha.getMonth() + 1, dia = fecha.getDate();
  if (mes === 10 || (mes === 11 && dia <= 2)) return 'halloween';
  if (mes === 11 || mes === 12 || (mes === 1 && dia <= 6)) return 'navidad';
  return '';
}

const montarDecoracion = {
  // Navidad corporativa: todo vive en el riel (persistente en la SPA, se
  // monta una sola vez) y en el encabezado de página. Nada toca botones,
  // formularios ni la etiqueta. Partículas y luces son CSS (sin temporizadores).
  navidad() {
    const rail = document.querySelector('.rail');
    if (!rail) return;

    const nieve = document.createElement('div');
    nieve.className = 'xmas-snow';
    nieve.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 26; i++) {
      const f = document.createElement('span');
      const tam = 1.5 + ((i * 7) % 4) * 0.5;               // 1,5 a 3 px
      f.style.left = ((i * 37) % 100) + '%';
      f.style.width = f.style.height = tam + 'px';
      f.style.setProperty('--o', (0.25 + ((i * 11) % 35) / 100).toFixed(2));
      f.style.setProperty('--dx', (((i * 13) % 24) - 12) + 'px');
      f.style.animationDuration = (16 + ((i * 13) % 12)) + 's';
      f.style.animationDelay = '-' + ((i * 2.3) % 24).toFixed(1) + 's';
      nieve.appendChild(f);
    }
    rail.prepend(nieve);

    // Guirnalda de luces cálidas, fina, en el borde superior del riel
    const luces = document.createElement('div');
    luces.className = 'xmas-luces';
    luces.setAttribute('aria-hidden', 'true');
    let bombillas = '';
    for (let j = 0; j < 9; j++) {
      const x = 8 + j * 31, y = 4 + Math.sin((j / 8) * Math.PI) * 9;
      bombillas += '<circle class="xmas-bombilla" cx="' + x + '" cy="' + (y + 3).toFixed(1) + '" r="2.4" style="animation-delay:' + ((j * 0.45) % 3).toFixed(2) + 's"/>';
    }
    luces.innerHTML = '<svg viewBox="0 0 264 20" preserveAspectRatio="none"><path d="M0 4 Q132 24 264 4" fill="none" stroke="rgba(244,196,96,.35)" stroke-width="1" vector-effect="non-scaling-stroke"/>' + bombillas + '</svg>';
    rail.prepend(luces);

    // Mensaje discreto: en el pie del riel y junto al estado del encabezado
    const estrella = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 2l2.4 6.9H22l-6 4.6 2.3 7.1L12 16.3 5.7 20.6 8 13.5 2 8.9h7.6Z" fill="currentColor"/></svg>';
    const pie = rail.querySelector('.rail-pie');
    if (pie) {
      const msg = document.createElement('p');
      msg.className = 'xmas-mensaje';
      msg.innerHTML = estrella + '<span>Feliz Navidad</span>';
      pie.prepend(msg);
    }
    const acc = document.getElementById('page-head-acc');
    if (acc) {
      const badge = document.createElement('span');
      badge.className = 'ui-badge xmas-badge';
      badge.innerHTML = estrella + '<span>Feliz Navidad</span>';
      acc.prepend(badge);
    }
  },

  halloween() {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) {
      const bats = document.createElement('div');
      bats.className = 'hw-bats';
      bats.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 7; i++) {
        const bat = document.createElement('span');
        bat.innerHTML = '<svg viewBox="0 0 44 22"><path d="M22 8c1-3 2-4 2-4l1 3c2-1 3-1 4 0 3-4 9-6 15-3-4 1-6 4-6 8-2-2-5-2-7 0-1-2-3-3-5-1-1-2-2-3-4-3s-3 1-4 3c-2-2-4-1-5 1-2-2-5-2-7 0 0-4-2-7-6-8 6-3 12-1 15 3 1-1 2-1 4 0l1-3s1 1 2 4Z"/></svg>';
        bat.style.top = (8 + ((i * 53) % 70)) + '%';
        bat.style.width = (28 + ((i * 9) % 20)) + 'px';
        bat.style.animationDuration = (9 + ((i * 7) % 8)) + 's';
        bat.style.animationDelay = '-' + ((i * 2.3) % 14).toFixed(1) + 's';
        bats.appendChild(bat);
      }
      sidebar.appendChild(bats);
    }

    const main = document.querySelector('.main');
    if (!main) return;

    const colores = ['#ea580c', '#1c1917', '#7c3aed'];
    const bunting = document.createElement('div');
    bunting.className = 'hw-bunting';
    bunting.setAttribute('aria-hidden', 'true');
    for (let j = 0; j < 16; j++) {
      const cell = document.createElement('div');
      cell.innerHTML = '<svg viewBox="0 0 100 30" preserveAspectRatio="none"><path d="M0 2 Q50 30 100 2" fill="none" stroke="#3b2557" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><i></i>';
      cell.querySelector('i').style.background = colores[j % 3];
      bunting.appendChild(cell);
    }
    main.prepend(bunting);

    const spider = document.createElement('div');
    spider.className = 'hw-spider';
    spider.setAttribute('aria-hidden', 'true');
    spider.innerHTML = '<svg viewBox="0 0 30 30"><g stroke="#1c1917" stroke-width="1.6" fill="none" stroke-linecap="round">'
      + '<path d="M15 15 5 8 2 3M15 16 4 15 1 11M15 17 5 21 2 26M15 18 7 25 5 29M15 15l10-7 3-5M15 16l11-1 3-4M15 17l10 4 3 5M15 18l8 7 2 4"/></g>'
      + '<ellipse cx="15" cy="17" rx="5" ry="6" fill="#1c1917"/><circle cx="15" cy="10" r="3.5" fill="#1c1917"/>'
      + '<circle cx="13.7" cy="9.6" r=".9" fill="#ef4444"/><circle cx="16.3" cy="9.6" r=".9" fill="#ef4444"/></svg>';
    main.appendChild(spider);

    const calabaza = (x, y, s) => '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')">'
      + '<ellipse cx="-15" rx="21" ry="29" fill="#ea580c"/><ellipse cx="15" rx="21" ry="29" fill="#ea580c"/><ellipse rx="19" ry="30" fill="#f97316"/>'
      + '<path d="M-3-29c-1-8 3-14 9-16l2 4c-4 2-5 6-5 12Z" fill="#3f6212"/>'
      + '<path d="M-18-6-10-17-4-6ZM4-6l6-11 8 11ZM-3 1l3-5 3 5Z" fill="#fde047"/>'
      + '<path d="M-20 6Q0 26 20 6q-8 7-12 4l-3 5-4-5-4 5-4-5q-5 3-13-4Z" fill="#fde047"/></g>';
    const tumba = (x, y, r) => '<g transform="translate(' + x + ' ' + y + ') rotate(' + r + ')">'
      + '<path d="M-18 0v-32a18 18 0 0 1 36 0V0Z" fill="#9ca3af"/><path d="M-18 0v-32a18 18 0 0 1 9-15.6V0Z" fill="#b6bcc6"/>'
      + '<text y="-24" text-anchor="middle" font-family="Inter,sans-serif" font-size="10" font-weight="700" fill="#4b5563">RIP</text></g>';
    const fondo = document.createElement('div');
    fondo.className = 'hw-ground';
    fondo.setAttribute('aria-hidden', 'true');
    fondo.innerHTML = '<svg class="hw-izq" viewBox="0 0 220 150">' + calabaza(70, 98, 1) + calabaza(150, 114, 0.6) + '</svg>'
      + '<svg class="hw-der" viewBox="0 0 220 150">' + tumba(60, 130, -6) + tumba(120, 127, 4) + calabaza(180, 108, 0.7) + '</svg>'
      + '<svg class="hw-suelo" viewBox="0 0 1130 150" preserveAspectRatio="none">'
      + '<path d="M0 128 C140 112 260 130 400 122 C560 112 680 132 820 122 C940 114 1040 116 1130 124 L1130 150 L0 150 Z" fill="#3b2557"/>'
      + '<path d="M0 140 C180 130 340 146 540 136 C740 126 920 144 1130 134 L1130 150 L0 150 Z" fill="#2a1a40"/></svg>';
    main.appendChild(fondo);
  }
};

const decoracionMontada = {};

function aplicarDecoracion(preferencia) {
  const pref = preferencia || 'auto';
  try { localStorage.setItem(STORAGE_KEYS.DECORACION, pref); } catch { /* sin almacenamiento */ }
  const tema = pref === 'auto' ? temaDecoracionPorFecha() : (TEMAS_DECORACION.includes(pref) ? pref : '');
  if (tema && !decoracionMontada[tema]) {
    montarDecoracion[tema]();
    decoracionMontada[tema] = true;
  }
  TEMAS_DECORACION.forEach(t => document.body.classList.toggle(t, t === tema));
}

(function () {
  let pref = 'auto';
  try { pref = localStorage.getItem(STORAGE_KEYS.DECORACION) || 'auto'; } catch { /* sin almacenamiento */ }
  aplicarDecoracion(pref);
})();
