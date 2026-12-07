// Links between the parts of the demo.
// Mark a link with data-demo-step="cards" (or start, signin, home, regions, garment; "home/A" picks a version)
// and give it a normal href as well. Inside the demo shell the click moves the shell to that step;
// opened alone, the href is followed as usual.
document.addEventListener('click', function (e) {
  var link = e.target.closest && e.target.closest('[data-demo-step]');
  if (!link || window.parent === window) return;
  e.preventDefault();
  window.parent.postMessage({ gfsDemo: 'goto', step: link.getAttribute('data-demo-step') }, '*');
});

// Left and Right step through the pages keep working while focus is inside the page.
// Keys typed into fields, or already handled by the page, stay with the page.
window.addEventListener('keydown', function (e) {
  if (window.parent === window || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  if (!/^(ArrowLeft|ArrowRight)$/.test(e.key)) return;
  var t = e.target;
  if (t.closest && t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="tab"], [role="radio"], [role="listbox"], [role="option"], [role="menuitem"], [role="combobox"], [role="spinbutton"]')) return;
  e.preventDefault();
  window.parent.postMessage({ gfsDemo: 'key', key: e.key }, '*');
});
