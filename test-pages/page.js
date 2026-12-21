// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Richard Lavallee (RLE)
// Ce fichier fait partie de Brave_extract. Voir LICENSE et NOTICE.

// Dynamic behaviours of the local test page.
(function () {
  // Canvas drawing (untainted: exportable when the option is enabled).
  const canvas = document.getElementById('canvas');
  const g = canvas.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 320, 160);
  grad.addColorStop(0, '#3b5bdb');
  grad.addColorStop(1, '#e8590c');
  g.fillStyle = grad;
  g.fillRect(0, 0, 320, 160);
  g.fillStyle = '#fff';
  g.font = '28px sans-serif';
  g.fillText('canvas', 110, 90);

  // Blob URL image (only readable from this page context).
  canvas.toBlob((blob) => {
    if (blob) document.getElementById('blob-img').src = URL.createObjectURL(blob);
  }, 'image/png');

  // Image added 1.5 s after load: found by the MutationObserver during a deep scan.
  setTimeout(() => {
    const img = document.createElement('img');
    img.src = 'images/dynamic-1024x768.png';
    img.alt = 'image dynamique';
    img.width = 200;
    document.getElementById('dynamic-target').appendChild(img);
  }, 1500);

  // Lazy loader: swaps data-src into src when the element approaches the viewport.
  const lazyObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      if (el.dataset.src) el.src = el.dataset.src;
      if (el.dataset.bg) el.style.backgroundImage = `url(${el.dataset.bg})`;
      lazyObserver.unobserve(el);
    }
  }, { rootMargin: '100px' });
  document.querySelectorAll('img.lazy, .lazy-bg').forEach((el) => lazyObserver.observe(el));

  // Infinite scroll simulation: two real batches, then placeholders up to a hard cap.
  let page = 0;
  const list = document.getElementById('infinite-list');
  new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting || page >= 6) return;
    page++;
    const img = document.createElement('img');
    img.src = page <= 2 ? `images/infinite-${page}-900x600.png` : `images/infinite-${((page - 1) % 2) + 1}-900x600.png?page=${page}`;
    img.alt = `scroll ${page}`;
    img.width = 300;
    list.appendChild(img);
  }, { rootMargin: '200px' }).observe(document.getElementById('infinite-sentinel'));
})();
