/* ==========================================================================
   Guardian business card editor: shared behaviour for all three stagings.

   HOW A STAGING FILE USES THIS
   ----------------------------------------------------------------------------
   Load order (plain tags, works from disk, no modules, no fetch):

     <link rel="stylesheet" href="editor.css">
     <style> ...staging styles... </style>            (after editor.css)
     <body>
       <script>window.STAGING = { ... };</script>     (before editor.js)
       <script src="assets/qr-data.js"></script>
       <script src="editor.js"></script>
     </body>

   editor.js builds the whole page (top bar, viewer, card, form) inside <body>.
   The staging file writes no markup.

   1. Settings: window.STAGING (every key optional)
        maxTilt  degrees of tilt when the pointer reaches the stage edge  (10)
        restX    rotateX of the resting pose, degrees                      (0)
        restY    rotateY of the resting pose, degrees                      (0)
                 The pointer tilt is added on top: rotateX(restX - ny*maxTilt)
                 rotateY(restY + nx*maxTilt).
        depth    card thickness as a share of the card width               (0.005)
        ease     share of the remaining distance covered per 60 Hz frame   (0.10)
        onFrame  function(state), optional, see 4.

   2. Custom properties written on .stage (inline style) on every animation
      frame while the card moves, and once whenever it settles or resizes.
      They inherit to everything inside the stage, so faces, overlays and the
      shadow can use them from CSS alone.
        --tilt-x        total rotateX now applied to the card, e.g. "4.2deg"
        --tilt-y        total rotateY now applied, e.g. "-6.1deg"
        --tilt-nx       pointer tilt, unitless -1 (left limit) .. 1 (right)
        --tilt-ny       pointer tilt, unitless -1 (top limit) .. 1 (bottom)
                        (rest pose not included; 0 at rest)
        --pointer-x     pointer across the card, unitless 0 (left) .. 1, 0.5 at rest
        --pointer-y     pointer down the card, unitless 0 (top) .. 1, 0.5 at rest
        --pointer-over  unitless, eases to 1 while the pointer is over the
                        stage and back to 0 when it leaves (stays 0 on touch
                        screens and with reduced motion)
        --card-depth    card thickness in px (width * depth)
        --card-width    card width in px
      All are eased together, so CSS that uses them glides with the card.
      Use them with calc(), e.g.
        transform: translate(calc(var(--tilt-nx) * -10px), 14px);
        background: radial-gradient(at calc(var(--pointer-x) * 100%) ...);

      Theme properties a staging may set (editor.css gives defaults):
        --stage-bg       viewer column background
        --viewer-ink     Front/Back buttons, checkbox, status text, focus ring
        --viewer-ground  fill of the unpressed button and text of the pressed one
        --edge-lit       top and left edge faces
        --edge-away      bottom and right edge faces
        --grain-opacity  opacity of .face-grain (the feTurbulence texture)
        --perspective    perspective on .card-wrap (2000px)
        --flip-duration, --flip-ease   the Front/Back turn

   3. Stable class names (style them; do not change the markup)
        body > .topbar, .workspace > .viewer, .panel
        .viewer            the left column (background = --stage-bg)
        .stage             the area the pointer moves over; position: relative,
                           so .stage::before / ::after are free for a floor,
                           a pool of light, etc. (the card sits above at z-index 1)
                           Classes on it: .is-pointer-over, .is-back,
                           .tilt-enabled (fine pointer and motion allowed)
        .card-wrap         flat box the size of the card; holds the perspective
        .card-shadow       empty div behind the card, the size of the card.
                           Style it as the shadow (blur, offset, inset).
        .card              the 3D object; editor.js sets its transform (tilt)
        .flipper           turns the object over (.is-back = rotateY(180deg))
        .face              the two printed faces
        .face-front, .face-back
        .edge              the four edge faces:
        .edge-top, .edge-bottom, .edge-left, .edge-right
        .face-grain        empty overlay on each face, carries the grain texture
        .face-light        empty overlay on each face for light and shade
        .card-svg          the SVG of each face (do not restyle its text)
        .preview           the stage, the Front/Back switch and the status line
                           (pinned to the top of the screen on narrow screens)
        .status            the fit line, laid over the foot of the stage
        .viewer-controls, .sides   the Front/Back switch
      Do not put filter, opacity < 1, overflow or clip-path on .card-wrap's
      children .card / .flipper: any of those flattens the 3D box.

   4. window.STAGING.onFrame(state), optional, called after the properties
      above are written, on the same frames. Errors in it are caught.
        state = {
          tiltX, tiltY,          degrees, total, as applied
          nx, ny,                -1..1 pointer tilt
          pointerX, pointerY,    0..1
          over,                  0..1
          side,                  'front' or 'back'
          moving,                true while easing
          reducedMotion,         true when the card does not follow the pointer
          depth, width,          px
          stage, wrap, card, flipper   the elements
        }
   ========================================================================== */
(function () {
  'use strict';

  const SVGNS = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  const S = window.STAGING || {};
  const CFG = {
    maxTilt: num(S.maxTilt, 10),
    restX: num(S.restX, 0),
    restY: num(S.restY, 0),
    depth: num(S.depth, 0.005),
    ease: Math.min(1, Math.max(0.01, num(S.ease, 0.10))),
    onFrame: typeof S.onFrame === 'function' ? S.onFrame : null
  };

  /* ---------- Data ---------- */

  // Geometry in points, from assets/card-geometry.txt and the brief.
  const GEO = {
    headCx: 178.2,          // name and title centre
    headZone: 111.6,        // name and title zone width
    headFirst: 35.8,        // name baseline
    pitch: 13.2,            // line pitch for name and title
    headLast: 62.2,         // lowest baseline the name/title block may use
    contactCx: 126,
    contactZone: 216,
    contactFour: [81.2, 92.9, 104.6, 116.3],  // Individual
    contactThree: [87.0, 98.7, 110.4],        // Driver, Terminal
    contactTight: [78.4, 117.6],              // first and last baseline for five lines
    minScale: 0.9
  };

  // Reference strings and their widths on the real card.
  const STYLES = {
    name:    { cls: 't-name',    ref: 'FirstName LastName',             refWidth: 101.1, fallback: 11.6 },
    title:   { cls: 't-title',   ref: 'Marketing Specialist',           refWidth: 91.4,  fallback: 11.6 },
    contact: { cls: 't-contact', ref: 'name@guardianofthehighways.com', refWidth: 142.5, fallback: 11.3 }
  };
  const SIZE = { name: STYLES.name.fallback, title: STYLES.title.fallback, contact: STYLES.contact.fallback };

  const LOCATIONS = {
    wpb: { label: 'West Palm Beach, FL', city: 'West Palm Beach', qr: 'west-palm-beach',
           address: '4701 East Ave • West Palm Beach, FL 33407', main: '(561) 555-0100' },
    psl: { label: 'Port St. Lucie, FL', city: 'Port St. Lucie', qr: 'port-st-lucie',
           address: '8920 Glades Cut Off Rd • Port St. Lucie, FL 34986', main: '(772) 555-0100' }
  };

  // Which optional fields each card type shows. Location, website, main phone
  // and quantity are on every type.
  const TYPE_FIELDS = {
    individual: ['name', 'title', 'email', 'cell', 'fax', 'fit'],
    driver: ['name', 'cell', 'fit'],
    terminal: ['fax']
  };

  const WEBSITE = 'www.guardianfleetservice.com';
  const LONG = ' is longer than the card can hold cleanly. Contact your Fully Promoted team for a custom layout.';
  const SUFFIXES = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i;

  const MAX_PACKS = 5;
  // opt: whether the optional cell and fax lines are open in the form.
  const state = { type: 'individual', location: 'wpb', packs: 1, opt: { cell: false, fax: false } };

  /* ---------- Markup ---------- */

  const CHEVRON = '<svg class="dropdown-chevron" viewBox="0 0 14 9" aria-hidden="true" focusable="false"><path d="M1 1l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  const CHECK = '<svg class="check-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

  function dropdown(key, labelText, options, value) {
    const cur = options.find((o) => o[0] === value) || options[0];
    return (
      '<span class="label" id="' + key + 'Label">' + labelText + '</span>' +
      '<div class="dropdown' + (key === 'packs' ? ' up' : '') + '" id="' + key + 'Dropdown">' +
        '<button type="button" class="dropdown-button" id="' + key + 'Button" aria-haspopup="listbox" aria-expanded="false" aria-controls="' + key + 'List" aria-labelledby="' + key + 'Label ' + key + 'Button">' +
          '<span class="dropdown-value">' + cur[1] + '</span>' + CHEVRON +
        '</button>' +
        '<ul class="dropdown-list" id="' + key + 'List" role="listbox" tabindex="-1" aria-labelledby="' + key + 'Label" hidden>' +
          options.map((o) =>
            '<li class="dropdown-option" role="option" id="' + key + '-opt-' + o[0] + '" data-value="' + o[0] + '" data-label="' + o[1] + '" aria-selected="' + (o[0] === value) + '">' +
              CHECK + '<span>' + o[1] + '</span>' + (o[2] ? '<span class="opt-note">' + o[2] + '</span>' : '') + '</li>'
          ).join('') +
        '</ul>' +
      '</div>'
    );
  }

  const SAFE = '<rect class="safe" x="9" y="9" width="234" height="126" fill="none" stroke="#0A84FF" stroke-width="0.6"/>';
  // tagline.png ink box 10..1780 x 8..69 px mapped to x 18.7..231.1, y 125.0..132.2
  const TAGLINE = '<image href="assets/tagline.png" x="17.500" y="124.056" width="214.800" height="8.970" preserveAspectRatio="none"/>';

  const ICON = {
    search: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>',
    arrow: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12h15M13 6l6 6-6 6"/></svg>',
    user: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>',
    cart: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 4h2.5l2.2 11h11.1L21 7.5H6.4"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="17.5" cy="19.5" r="1.3"/></svg>',
    lock: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="2.5" y="7" width="11" height="7.5" rx="1"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/></svg>',
    plus: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 12h14"/></svg>',
    close: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>'
  };

  const NAV = ['Women', 'Men', 'Headwear', 'Outerwear', 'Bags'];

  const TEMPLATE =
'<a class="skip" href="#main">Skip to the store</a>' +
'<header class="store-header">' +
  '<div class="store-top">' +
    '<a class="store-logo" href="../index.html#home" data-demo-step="home"><img src="assets/logo-wide-on-dark.png" alt="Guardian Fleet Services store home" width="1600" height="220"></a>' +
    '<form class="store-search" role="search" onsubmit="return false">' +
      '<label for="store-q">' + ICON.search + 'Search<span class="vh"> the store</span></label>' +
      '<input id="store-q" type="search" autocomplete="off">' +
      '<button type="submit">Go' + ICON.arrow + '</button>' +
    '</form>' +
    '<div class="store-account">' +
      '<a href="../index.html#signin" data-demo-step="signin">' + ICON.user + 'Account</a>' +
      '<a href="#cart">' + ICON.cart + '<span>Cart (<span id="cart-count">0</span>)</span></a>' +
    '</div>' +
  '</div>' +
  '<div class="store-bar">' +
    '<nav class="store-nav" aria-label="Store">' +
      NAV.map((n) => '<a href="../index.html#garment" data-demo-step="garment">' + n + '</a>').join('') +
      '<a href="../index.html#cards" data-demo-step="cards">Print &amp; Promo</a>' +
      '<a href="../index.html#cards" data-demo-step="cards" aria-current="page">Business Cards</a>' +
      '<a href="../index.html#regions" data-demo-step="regions">Companies</a>' +
    '</nav>' +
    '<p class="store-for">Ordering for <strong id="ordering-for">Ace Wrecker</strong> · <span id="ordering-region">Florida–Georgia</span></p>' +
  '</div>' +
'</header>' +
'<main class="workspace" id="main">' +
  '<section class="viewer" aria-labelledby="pageTitle">' +
    '<div class="viewer-head">' +
      '<h1 id="pageTitle">Business cards</h1>' +
      '<fieldset class="field type-field">' +
        '<legend>Card type</legend>' +
        '<div class="segmented">' +
          '<label class="seg"><input type="radio" name="cardType" value="individual" checked><span>Individual</span></label>' +
          '<label class="seg"><input type="radio" name="cardType" value="driver"><span>Driver</span></label>' +
          '<label class="seg"><input type="radio" name="cardType" value="terminal"><span>Terminal</span></label>' +
        '</div>' +
      '</fieldset>' +
    '</div>' +
    '<div class="preview">' +
    '<div class="stage" id="stage">' +
      '<div class="card-wrap" id="cardWrap">' +
        '<div class="card-shadow" aria-hidden="true"></div>' +
        '<div class="card" id="card">' +
          '<div class="flipper" id="flipper">' +
            '<div class="edge edge-top" aria-hidden="true"></div>' +
            '<div class="edge edge-bottom" aria-hidden="true"></div>' +
            '<div class="edge edge-left" aria-hidden="true"></div>' +
            '<div class="edge edge-right" aria-hidden="true"></div>' +
            '<div class="face face-front" id="faceFront">' +
              '<svg class="card-svg" viewBox="0 0 252 144" role="img" id="frontSvg" aria-label="Card front">' +
                '<rect width="252" height="144" fill="#FFFFFF"/>' +
                // logo-stacked.png ink box 50..1341 x 89..925 px mapped to x 12.7..97.9, y 10.8..66.0
                '<image href="assets/logo-stacked.png" x="9.400" y="4.926" width="92.394" height="65.995" preserveAspectRatio="none"/>' +
                '<text id="tName" class="t-name" text-anchor="middle"></text>' +
                '<text id="tTitle" class="t-title" text-anchor="middle"></text>' +
                '<text id="tAddress" class="t-contact" text-anchor="middle"></text>' +
                '<text id="tEmail" class="t-contact" text-anchor="middle"></text>' +
                '<text id="tPhones" class="t-contact" text-anchor="middle"></text>' +
                '<text id="tWebsite" class="t-contact" text-anchor="middle"></text>' +
                TAGLINE + SAFE +
              '</svg>' +
              '<div class="face-grain" aria-hidden="true"></div>' +
              '<div class="face-light" aria-hidden="true"></div>' +
            '</div>' +
            '<div class="face face-back" id="faceBack" aria-hidden="true">' +
              '<svg class="card-svg" viewBox="0 0 252 144" role="img" id="backSvg" aria-label="Card back: Guardian Fleet Services logo">' +
                '<rect width="252" height="144" fill="#FFFFFF"/>' +
                '<g id="backIndividual">' +
                  '<image href="assets/card-back.png" x="0" y="0" width="252" height="144" preserveAspectRatio="none"/>' +
                '</g>' +
                '<g id="backReview" display="none">' +
                  '<text id="rHeading" class="t-name" text-anchor="middle"></text>' +
                  '<text id="rLine" class="t-contact" text-anchor="middle"></text>' +
                  '<svg id="qrGoogle" x="63" y="51" width="50" height="50" shape-rendering="crispEdges"><path fill="#000000"/></svg>' +
                  '<svg id="qrYelp" x="139" y="51" width="50" height="50" shape-rendering="crispEdges"><path fill="#000000"/></svg>' +
                  '<text id="rGoogle" class="t-contact" text-anchor="middle"></text>' +
                  '<text id="rYelp" class="t-contact" text-anchor="middle"></text>' +
                  TAGLINE +
                '</g>' +
                SAFE +
              '</svg>' +
              '<div class="face-grain" aria-hidden="true"></div>' +
              '<div class="face-light" aria-hidden="true"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>' +
    '<div class="viewer-controls">' +
      '<div class="sides" role="group" aria-label="Card side">' +
        '<button type="button" id="showFront" aria-pressed="true">Front</button>' +
        '<button type="button" id="showBack" aria-pressed="false">Back</button>' +
      '</div>' +
    '</div>' +
    '<p class="status" id="status" role="status" aria-live="polite"></p>' +
    '</div>' +
    '<svg id="measure" class="card-svg" aria-hidden="true" focusable="false"><text id="measureText" font-size="100" x="0" y="100"></text></svg>' +
  '</section>' +

  '<div class="side">' +
  '<section class="panel" aria-label="Card details">' +
    '<form id="cardForm" novalidate autocomplete="off">' +

      '<p class="proposal" id="proposalNote" hidden></p>' +

      '<section class="group" data-field="name" aria-labelledby="gPerson">' +
        '<h2 id="gPerson" class="vh">Person</h2>' +
        '<div class="row">' +
          '<div class="field" data-field="name">' +
            '<label for="name">Name</label>' +
            '<input type="text" id="name" value="Jordan Avery" spellcheck="false" autocapitalize="words">' +
          '</div>' +
          '<div class="field" data-field="title">' +
            '<label for="title">Title</label>' +
            '<input type="text" id="title" value="Terminal Manager" autocapitalize="words">' +
          '</div>' +
        '</div>' +
        '<div class="fit-row" data-field="fit">' +
          '<span class="label" id="fitLabel">Samples</span>' +
          '<div class="samples" role="group" aria-labelledby="fitLabel">' +
            '<button type="button" class="text-btn" data-sample="short" data-name="Al Yu" data-title="Driver" data-user="ayu">Short</button>' +
            '<button type="button" class="text-btn" data-sample="typical" data-name="Jordan Avery" data-title="Terminal Manager" data-user="javery" data-cell="7725550123">Typical</button>' +
            '<button type="button" class="text-btn" data-sample="long" data-name="Christopher Hollingsworth" data-title="Regional Vice President of Operations" data-user="chollingsworth" data-cell="5615550148" data-fax="5615550149">Long</button>' +
            '<button type="button" class="text-btn" data-sample="two" data-name="Maria Guadalupe Hernandez-Rodriguez" data-title="Heavy Duty Recovery Supervisor" data-user="mhernandez-rodriguez">Two last names</button>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="group" aria-labelledby="gWhere">' +
        '<h2 id="gWhere" class="vh">Location</h2>' +
        '<div class="row row-where">' +
          '<div class="field">' +
            dropdown('location', 'Your terminal', [['wpb', LOCATIONS.wpb.label], ['psl', LOCATIONS.psl.label]], 'wpb') +
          '</div>' +
          '<div class="field">' +
            '<span class="label" id="websiteLabel">Website</span>' +
            '<p class="fixed" id="website" aria-labelledby="websiteLabel websiteText">' + ICON.lock + '<span id="websiteText">' + WEBSITE + '<span class="vh">, set by Guardian</span></span></p>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="group" aria-labelledby="gContact">' +
        '<h2 id="gContact" class="vh">Contact</h2>' +
        '<div class="field" data-field="email">' +
          '<label for="email">Email</label>' +
          '<input type="text" id="email" value="javery@guardianofthehighways.com" spellcheck="false" autocapitalize="off" inputmode="email">' +
          '<div class="domains" role="group" aria-label="Email domain">' +
            '<button type="button" class="domain" data-domain="@guardianofthehighways.com">guardianofthehighways.com</button>' +
            '<button type="button" class="domain" data-domain="@gfstow.com">gfstow.com</button>' +
          '</div>' +
        '</div>' +
        '<fieldset class="field phones-field">' +
          '<legend class="vh">Phone numbers</legend>' +
          '<div class="phones">' +
            '<div class="sub">' +
              '<label for="phoneMain">Main phone</label>' +
              '<input type="tel" id="phoneMain" inputmode="tel" value="' + LOCATIONS.wpb.main + '" aria-describedby="mainError" aria-required="true">' +
            '</div>' +
            '<div class="sub" data-field="cell" data-opt="cell">' +
              '<label for="phoneCell">Cell</label>' +
              '<div class="line-input"><input type="tel" id="phoneCell" inputmode="tel" value="">' +
              '<button type="button" class="line-remove" data-remove="cell" aria-label="Remove cell">' + ICON.close + '</button></div>' +
            '</div>' +
            '<div class="sub" data-field="fax" data-opt="fax">' +
              '<label for="phoneFax">Fax</label>' +
              '<div class="line-input"><input type="tel" id="phoneFax" inputmode="tel" value="">' +
              '<button type="button" class="line-remove" data-remove="fax" aria-label="Remove fax">' + ICON.close + '</button></div>' +
            '</div>' +
            '<div class="adds" id="phoneAdds">' +
              '<button type="button" class="text-btn line-add" data-add="cell">' + ICON.plus + 'Add a cell</button>' +
              '<button type="button" class="text-btn line-add" data-add="fax">' + ICON.plus + 'Add a fax</button>' +
            '</div>' +
          '</div>' +
          '<p class="field-error" id="mainError"></p>' +
        '</fieldset>' +
      '</section>' +
    '</form>' +
  '</section>' +
'<section class="actionbar" aria-label="Quantity and cart">' +
  '<p class="action-msg" id="actionMsg" role="status" aria-live="polite"></p>' +
  '<p class="qty-figure" aria-hidden="true"><span class="qty-num" id="cardsBig">500</span> cards</p>' +
  '<div class="order">' +
    '<div class="stepper" role="group" aria-label="Quantity in packs of 500">' +
      '<button type="button" class="step" id="packLess" aria-label="One pack fewer">' + ICON.minus + '</button>' +
      '<output class="step-value" id="packCount" aria-live="polite">1 pack<span class="vh">, 500 cards</span></output>' +
      '<button type="button" class="step" id="packMore" aria-label="One more pack">' + ICON.plus + '</button>' +
    '</div>' +
    '<button type="button" class="btn btn-primary" id="approve">' + ICON.cart + 'Add to cart</button>' +
  '</div>' +
'</section>' +
'</div>' +
'</main>' +
'<footer class="store-footer">' +
  '<img src="assets/logo-wide-on-dark.png" alt="Guardian Fleet Services" width="204" height="28">' +
  '<p class="ft-tag">Towing • Recovery • Transportation</p>' +
  '<p>Built and decorated by Fully Promoted Vero Beach for Guardian Fleet Services.</p>' +
'</footer>';

  /* ---------- Measurement ---------- */

  const widthCache = new Map();

  // Width of `text` per one unit of font size, in the given style.
  function unitWidth(style, text) {
    if (!text) return 0;
    const key = style + '|' + text;
    if (widthCache.has(key)) return widthCache.get(key);
    let w = 0;
    const el = $('measureText');
    if (el && typeof el.getComputedTextLength === 'function') {
      try {
        el.setAttribute('class', STYLES[style].cls);
        el.textContent = text;
        w = el.getComputedTextLength() / 100;
      } catch (e) { w = 0; }
    }
    if (!(w > 0) || !isFinite(w)) {
      return text.length * 0.5; // rough estimate; not cached, so a later real measurement wins
    }
    widthCache.set(key, w);
    return w;
  }
  const widthAt = (style, text, size) => unitWidth(style, text) * size;

  // Set each style's size so its reference string matches the real card.
  function calibrate() {
    widthCache.clear();
    Object.keys(STYLES).forEach((k) => {
      const st = STYLES[k];
      const per = unitWidth(k, st.ref);
      const size = per > 0 ? st.refWidth / per : NaN;
      SIZE[k] = (size > 4 && size < 30) ? size : st.fallback;
    });
  }

  /* ---------- Fit rules ---------- */

  function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  // Pick the space to wrap at. Names break before the surname; titles where lines balance best.
  function splitLines(style, text, mode) {
    const words = text.split(' ');
    if (words.length < 2) return null;
    if (mode === 'name') {
      let cut = words.length - 1;
      if (cut > 1 && SUFFIXES.test(words[cut])) cut -= 1;
      return [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
    }
    let best = null, bestW = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const w = Math.max(unitWidth(style, a), unitWidth(style, b));
      if (w < bestW) { bestW = w; best = [a, b]; }
    }
    return best;
  }

  // Returns { lines, size, action } where action is none | scaled | wrapped | overflow.
  function fit(style, text, zone, wrapMode) {
    const full = SIZE[style];
    const w = widthAt(style, text, full);
    if (!text || w <= zone) return { lines: [text], size: full, action: 'none' };
    if (w * GEO.minScale <= zone) return { lines: [text], size: full * (zone / w) * 0.999, action: 'scaled' };
    const split = wrapMode ? splitLines(style, text, wrapMode) : null;
    if (!split) return { lines: [text], size: full * GEO.minScale, action: 'overflow' };
    const w2 = Math.max(widthAt(style, split[0], full), widthAt(style, split[1], full));
    if (w2 <= zone) return { lines: split, size: full, action: 'wrapped' };
    return { lines: split, size: full * Math.max(GEO.minScale, (zone / w2) * 0.999), action: 'overflow' };
  }

  function note(label, res, notes) {
    if (res.action === 'scaled') notes.push(label + ' set slightly smaller to fit.');
    else if (res.action === 'wrapped') notes.push(label + ' wrapped to two lines.');
    else if (res.action === 'overflow') notes.push('This ' + label.toLowerCase() + LONG);
  }

  const PHONE_NAMES = { 'C': 'Cell', 'F': 'Fax' };

  function phoneLines(main, cell, fax, notes) {
    const full = SIZE.contact, zone = GEO.contactZone;
    const entries = [];
    if (main) entries.push('P: ' + main);
    if (cell) entries.push('C: ' + cell);
    if (fax) entries.push('F: ' + fax);
    if (!entries.length) return [];
    const one = entries.join(' • ');
    const w = widthAt('contact', one, full);
    if (w <= zone) return [{ text: one, size: full }];
    if (w * GEO.minScale <= zone) {
      notes.push('Phone numbers set slightly smaller to fit.');
      return [{ text: one, size: full * (zone / w) * 0.999 }];
    }
    if (entries.length > 1) {
      const lastEntry = entries[entries.length - 1];
      notes.push((PHONE_NAMES[lastEntry.charAt(0)] || 'Last number') + ' moved to its own line.');
      const rest = entries.slice(0, -1).join(' • ');
      return [rest, lastEntry].map((t) => {
        const r = fit('contact', t, zone, null);
        if (r.action === 'overflow') notes.push('These phone numbers' + LONG.replace(' is ', ' are '));
        return { text: t, size: r.size };
      });
    }
    notes.push('These phone numbers' + LONG.replace(' is ', ' are '));
    return [{ text: one, size: full * GEO.minScale }];
  }

  // Baselines for the contact block: the type's own set, or spread evenly when
  // the phones need an extra line, keeping the website clear of the tagline.
  function contactBaselines(type, count) {
    const base = type === 'individual' ? GEO.contactFour : GEO.contactThree;
    if (count <= base.length) return base.slice();
    if (count === 4) return GEO.contactFour.slice();
    const a = GEO.contactTight[0], b = GEO.contactTight[1], step = (b - a) / (count - 1);
    return Array.from({ length: count }, (_, i) => a + i * step);
  }

  /* ---------- Drawing ---------- */

  // items: [{ text, x, y, size }]
  function drawText(el, items) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    items.forEach((it) => {
      if (!it.text) return;
      const t = document.createElementNS(SVGNS, 'tspan');
      t.setAttribute('x', String(it.x));
      t.setAttribute('y', it.y.toFixed(2));
      t.setAttribute('font-size', it.size.toFixed(3));
      t.textContent = it.text;
      el.appendChild(t);
    });
  }

  function drawQR(id, location, service) {
    const svg = $(id);
    const path = svg && svg.querySelector('path');
    if (!path) return;
    const all = window.GFS_QR;
    const q = all && all[location] && all[location][service];
    if (!q || !q.size || !q.path) { path.setAttribute('d', ''); return; }
    const key = location + '/' + service;
    if (svg.getAttribute('data-qr') === key) return;
    svg.setAttribute('viewBox', '0 0 ' + q.size + ' ' + q.size);
    path.setAttribute('d', q.path);
    svg.setAttribute('data-qr', key);
  }

  function drawReview(loc) {
    const heading = fit('name', 'How did we do?', GEO.contactZone, null);
    const line = fit('contact', 'Scan a code to leave us a review.', GEO.contactZone, null);
    drawText($('rHeading'), [{ text: 'How did we do?', x: 126, y: 28, size: heading.size }]);
    drawText($('rLine'), [{ text: 'Scan a code to leave us a review.', x: 126, y: 41, size: line.size }]);
    drawText($('rGoogle'), [{ text: 'Google', x: 88, y: 113, size: SIZE.contact }]);
    drawText($('rYelp'), [{ text: 'Yelp', x: 164, y: 113, size: SIZE.contact }]);
    drawQR('qrGoogle', loc.qr, 'google');
    drawQR('qrYelp', loc.qr, 'yelp');
  }

  function setDisplay(id, on) {
    const el = $(id);
    if (el) el.setAttribute('display', on ? 'inline' : 'none');
  }

  /* ---------- Form ---------- */

  function val(id) { const el = $(id); return el ? clean(el.value) : ''; }
  function uses(field) { return (TYPE_FIELDS[state.type] || TYPE_FIELDS.individual).indexOf(field) >= 0; }

  function readForm() {
    const loc = LOCATIONS[state.location] || LOCATIONS.wpb;
    return {
      type: TYPE_FIELDS[state.type] ? state.type : 'individual',
      loc: loc,
      name: uses('name') ? val('name') : '',
      title: uses('title') ? val('title') : '',
      email: uses('email') ? val('email').replace(/\s/g, '') : '',
      website: WEBSITE,
      address: loc.address,
      main: val('phoneMain'),
      cell: uses('cell') && state.opt.cell ? val('phoneCell') : '',
      fax: uses('fax') && state.opt.fax ? val('phoneFax') : '',
      packs: state.packs
    };
  }

  function update() {
    try {
      const v = readForm();
      const notes = [];

      // Name and title (Terminal: city and the word Terminal; Driver: name and the word Driver)
      const head = v.type === 'terminal' ? v.loc.city : v.name;
      const sub = v.type === 'individual' ? v.title : (v.type === 'driver' ? 'Driver' : 'Terminal');
      const nameRes = fit('name', head, GEO.headZone, v.type === 'terminal' ? 'title' : 'name');
      const titleRes = fit('title', sub, GEO.headZone, 'title');
      note(v.type === 'terminal' ? 'City' : 'Name', nameRes, notes);
      note('Title', titleRes, notes);
      const nameCount = Math.max(1, nameRes.lines.length);
      const total = nameCount + titleRes.lines.length;
      let first = GEO.headFirst;
      const last = first + (total - 1) * GEO.pitch;
      if (last > GEO.headLast) first -= last - GEO.headLast; // four lines: lift the block so it clears the address
      drawText($('tName'), nameRes.lines.map((t, i) => ({ text: t, x: GEO.headCx, y: first + i * GEO.pitch, size: nameRes.size })));
      drawText($('tTitle'), titleRes.lines.map((t, i) => ({ text: t, x: GEO.headCx, y: first + (nameCount + i) * GEO.pitch, size: titleRes.size })));

      // Contact block
      const addrRes = fit('contact', v.address, GEO.contactZone, null);
      const webRes = fit('contact', v.website, GEO.contactZone, null);
      const phones = phoneLines(v.main, v.cell, v.fax, notes);
      const slots = [{ el: 'tAddress', items: [{ text: v.address, size: addrRes.size }] }];
      if (v.type === 'individual') {
        const emailRes = fit('contact', v.email, GEO.contactZone, null);
        note('Email', emailRes, notes);
        slots.push({ el: 'tEmail', items: [{ text: v.email, size: emailRes.size }] });
      } else {
        drawText($('tEmail'), []);
      }
      slots.push({ el: 'tPhones', items: phones.length ? phones : [{ text: '', size: SIZE.contact }] });
      slots.push({ el: 'tWebsite', items: [{ text: v.website, size: webRes.size }] });
      const lineCount = slots.reduce((n, s) => n + s.items.length, 0);
      const baselines = contactBaselines(v.type, lineCount);
      let li = 0;
      slots.forEach((s) => {
        drawText($(s.el), s.items.map((it) => ({ text: it.text, x: GEO.contactCx, y: baselines[li++], size: it.size })));
      });

      // Back
      const review = v.type !== 'individual';
      setDisplay('backIndividual', !review);
      setDisplay('backReview', review);
      if (review) drawReview(v.loc);

      // Status under the card
      const status = $('status');
      if (status) status.textContent = Array.from(new Set(notes)).join(' ');

      // Accessible descriptions
      // aria-label, not an SVG <title>: a title shows as a tooltip under the pointer.
      const fl = $('frontSvg');
      if (fl) {
        fl.setAttribute('aria-label', 'Card front: ' + [head, sub, v.address, v.email, phones.map((p) => p.text).join(', '), v.website].filter(Boolean).join('; '));
      }
      const bl = $('backSvg');
      if (bl) {
        bl.setAttribute('aria-label', review
          ? 'Card back: How did we do? Scan a code to leave us a review. Google and Yelp review codes for ' + v.loc.city + '.'
          : 'Card back: Guardian Fleet Services logo');
      }

      // Form feedback
      const mainErr = $('mainError'), mainEl = $('phoneMain');
      if (mainErr && mainEl) {
        mainErr.textContent = v.main ? '' : 'Enter a main phone number. It is required on every card.';
        mainEl.setAttribute('aria-invalid', v.main ? 'false' : 'true');
      }
      const cards = (v.packs * 500).toLocaleString('en-US');
      const count = $('packCount');
      if (count) count.innerHTML = v.packs + (v.packs === 1 ? ' pack' : ' packs') + '<span class="vh">, ' + cards + ' cards</span>';
      const big = $('cardsBig');
      if (big) big.textContent = cards;
      const less = $('packLess'), more = $('packMore');
      if (less) less.setAttribute('aria-disabled', String(v.packs <= 1));
      if (more) more.setAttribute('aria-disabled', String(v.packs >= MAX_PACKS));

      // Driver and Terminal are proposals until Guardian's own files arrive.
      const prop = $('proposalNote');
      if (prop) {
        prop.hidden = !review;
        if (review) {
          prop.innerHTML = '<strong>Proposed layout.</strong> Guardian\u2019s own ' + (v.type === 'driver' ? 'Driver' : 'Terminal') +
            ' card file has not arrived, so this one is built from the Individual card. The review codes on the back are sample links.';
        }
      }

      // Mark the domain choice the address ends in; a hand-typed domain marks neither.
      const at = v.email.indexOf('@');
      const dom = at >= 0 ? v.email.slice(at).toLowerCase() : '';
      document.querySelectorAll('[data-domain]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-domain') === dom));
      });
    } catch (e) {
      if (window.console) console.warn('Card update skipped:', e);
    }
  }

  const IDLE_MSG = 'Check every line on the card before you add it to the cart.';
  function setMsg(text) {
    const m = $('actionMsg');
    if (!m) return;
    m.textContent = text || IDLE_MSG;
    m.classList.toggle('is-live', !!text);
  }

  /* ---------- Phone formatting ---------- */

  const MAX_DIGITS = 15;
  const digitsOf = (s) => String(s || '').replace(/\D/g, '');

  // "7729252147" -> "(772) 925-2147"; extra digits become " x12".
  function formatPhone(d) {
    d = d.slice(0, MAX_DIGITS);
    if (!d) return '';
    if (d.length <= 3) return '(' + d;
    if (d.length <= 6) return '(' + d.slice(0, 3) + ') ' + d.slice(3);
    let out = '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6, 10);
    if (d.length > 10) out += ' x' + d.slice(10);
    return out;
  }

  // Index in `str` just after its nth digit.
  function caretAfterDigits(str, n) {
    if (n <= 0) return 0;
    let seen = 0;
    for (let i = 0; i < str.length; i++) {
      if (str.charCodeAt(i) >= 48 && str.charCodeAt(i) <= 57 && ++seen === n) return i + 1;
    }
    return str.length;
  }

  function setPhone(el, value) {
    if (!el) return;
    const d = digitsOf(value).slice(0, MAX_DIGITS);
    el.value = formatPhone(d);
    el.setAttribute('data-digits', d);
    el.setAttribute('data-value', el.value);
  }

  function onPhoneInput(e) {
    const el = e.target;
    const prevDigits = el.getAttribute('data-digits') || '';
    const prevValue = el.getAttribute('data-value') || '';
    const caret = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    const type = e.inputType || '';
    const deleting = type ? type.indexOf('delete') === 0 : el.value.length < prevValue.length;
    let d = digitsOf(el.value);
    let n = digitsOf(el.value.slice(0, caret)).length;

    if (deleting && d === prevDigits && d.length) {
      // Only a bracket, space or dash went: remove the digit beside it instead.
      if (type === 'deleteContentForward') d = d.slice(0, n) + d.slice(n + 1);
      else if (n > 0) { d = d.slice(0, n - 1) + d.slice(n); n -= 1; }
    } else if (!deleting && !prevDigits && d.length === 11 && d.charAt(0) === '1') {
      d = d.slice(1); n = Math.max(0, n - 1);  // pasted with a leading +1
    }

    d = d.slice(0, MAX_DIGITS);
    n = Math.min(n, d.length);
    const out = formatPhone(d);
    el.value = out;
    el.setAttribute('data-digits', d);
    el.setAttribute('data-value', out);
    if (document.activeElement === el && el.setSelectionRange) {
      try { const p = caretAfterDigits(out, n); el.setSelectionRange(p, p); } catch (err) { /* ignore */ }
    }
  }

  /* ---------- Custom dropdown (ARIA listbox) ---------- */

  function makeDropdown(root, onChange) {
    if (!root) return null;
    const button = root.querySelector('.dropdown-button');
    const valueEl = root.querySelector('.dropdown-value');
    const list = root.querySelector('.dropdown-list');
    if (!button || !list) return null;
    const items = Array.prototype.slice.call(list.querySelectorAll('[role="option"]'));
    if (!items.length) return null;
    let selected = Math.max(0, items.findIndex((li) => li.getAttribute('aria-selected') === 'true'));
    let active = selected;
    let typed = '', typedAt = 0;

    const isOpen = () => !list.hidden;
    const labelOf = (i) => items[i].getAttribute('data-label') || items[i].textContent.trim();

    function render() {
      items.forEach((li, i) => {
        li.setAttribute('aria-selected', String(i === selected));
        li.classList.toggle('is-active', isOpen() && i === active);
      });
      if (valueEl) valueEl.textContent = labelOf(selected);
      if (isOpen()) list.setAttribute('aria-activedescendant', items[active].id);
      else list.removeAttribute('aria-activedescendant');
    }
    function open() {
      if (isOpen()) return;
      list.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      root.classList.add('is-open');
      active = selected;
      render();
      try { list.focus({ preventScroll: true }); } catch (e) { list.focus(); }
      try { list.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    }
    function close(focusButton) {
      if (isOpen()) {
        list.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        root.classList.remove('is-open');
        render();
      }
      if (focusButton) button.focus();
    }
    function choose(i) {
      const changed = i !== selected;
      selected = i;
      active = i;
      close(true);
      render();
      if (changed && onChange) onChange(items[i].getAttribute('data-value'));
    }
    function moveTo(i) {
      active = Math.max(0, Math.min(items.length - 1, i));
      render();
    }

    button.addEventListener('click', () => { if (isOpen()) close(true); else open(); });
    button.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
    });

    list.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowDown') { e.preventDefault(); moveTo(active + 1); }
      else if (k === 'ArrowUp') { e.preventDefault(); moveTo(active - 1); }
      else if (k === 'Home') { e.preventDefault(); moveTo(0); }
      else if (k === 'End') { e.preventDefault(); moveTo(items.length - 1); }
      else if (k === 'Enter' || k === ' ' || k === 'Spacebar') { e.preventDefault(); choose(active); }
      else if (k === 'Escape' || k === 'Esc') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (k === 'Tab') { close(true); /* Tab then moves on from the button */ }
      else if (k && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const now = Date.now();
        typed = (now - typedAt > 700 ? '' : typed) + k.toLowerCase();
        typedAt = now;
        const start = typed.length === 1 ? active + 1 : active;
        for (let j = 0; j < items.length; j++) {
          const i = (start + j) % items.length;
          if (labelOf(i).toLowerCase().indexOf(typed) === 0) { moveTo(i); break; }
        }
      }
    });

    items.forEach((li, i) => {
      li.addEventListener('click', () => choose(i));
      li.addEventListener('mousemove', () => { if (active !== i) moveTo(i); });
    });

    // Click elsewhere: close. Focus returns to the button unless the click
    // landed on another control that took focus.
    list.addEventListener('blur', (e) => {
      if (!isOpen() || root.contains(e.relatedTarget)) return;
      close(false);
      setTimeout(() => {
        const a = document.activeElement;
        if (!a || a === document.body || a === list) button.focus({ preventScroll: true });
      }, 0);
    });

    // Select a value from code (URL parameters): no focus, onChange runs.
    function set(value) {
      const i = items.findIndex((li) => li.getAttribute('data-value') === value);
      if (i < 0 || i === selected) return;
      selected = i; active = i; render();
      if (onChange) onChange(value);
    }

    return { close: close, set: set };
  }

  /* ---------- Wiring ---------- */

  // Shows the fields the card type uses; the optional cell and fax lines only
  // once they are added, and an "Add a ..." button for each one not yet open.
  function applyType() {
    document.querySelectorAll('[data-field]').forEach((el) => {
      const f = el.getAttribute('data-field');
      const opt = el.getAttribute('data-opt');
      el.hidden = !uses(f) || (!!opt && !state.opt[opt]);
    });
    let anyAdd = false;
    document.querySelectorAll('[data-add]').forEach((b) => {
      const f = b.getAttribute('data-add');
      b.hidden = !uses(f) || state.opt[f];
      if (!b.hidden) anyAdd = true;
    });
    const adds = $('phoneAdds');
    if (adds) adds.hidden = !anyAdd;
  }

  function setPacks(n, from) {
    const next = Math.min(MAX_PACKS, Math.max(1, n));
    if (next === state.packs) return;
    const up = next > state.packs;
    state.packs = next;
    setMsg('');
    update();
    // The count rolls in from the side it is moving toward. The figure is
    // complete without this; reduced motion skips it.
    const big = $('cardsBig');
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (big && big.animate && !still && from !== 'code') {
      big.animate(
        [{ transform: 'translateY(' + (up ? '0.32em' : '-0.32em') + ')', opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 340, easing: 'cubic-bezier(0.45, 0, 0.25, 1)' });
    }
  }

  const DD = {};

  function wireForm() {
    const form = $('cardForm');
    if (!form) return;
    form.addEventListener('submit', (e) => e.preventDefault());

    ['phoneMain', 'phoneCell', 'phoneFax'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      setPhone(el, el.value);
      el.addEventListener('input', onPhoneInput);  // runs before the form's input listener below
    });

    form.addEventListener('input', () => { setMsg(''); update(); });

    document.querySelectorAll('input[name="cardType"]').forEach((r) => r.addEventListener('change', () => {
      if (!r.checked) return;
      state.type = r.value;
      applyType();
      setMsg('');
      update();
    }));

    DD.location = makeDropdown($('locationDropdown'), (value) => {
      state.location = LOCATIONS[value] ? value : 'wpb';
      setPhone($('phoneMain'), LOCATIONS[state.location].main);
      setMsg('');
      update();
    });
    const less = $('packLess'), more = $('packMore');
    if (less) less.addEventListener('click', () => setPacks(state.packs - 1));
    if (more) more.addEventListener('click', () => setPacks(state.packs + 1));

    // A domain choice swaps only the part after the @; the field stays free text.
    form.querySelectorAll('[data-domain]').forEach((b) => b.addEventListener('click', () => {
      const email = $('email');
      email.value = email.value.split('@')[0].trim() + b.getAttribute('data-domain');
      setMsg('');
      update();
    }));

    // Optional phone lines: add opens the field and focuses it; remove clears
    // it, closes it and returns focus to its add button.
    form.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => {
      const f = b.getAttribute('data-add');
      state.opt[f] = true;
      applyType();
      setMsg('');
      update();
      const input = $(f === 'cell' ? 'phoneCell' : 'phoneFax');
      if (input) input.focus();
    }));
    form.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
      const f = b.getAttribute('data-remove');
      state.opt[f] = false;
      setPhone($(f === 'cell' ? 'phoneCell' : 'phoneFax'), '');
      applyType();
      setMsg('');
      update();
      const add = form.querySelector('[data-add="' + f + '"]');
      if (add) add.focus();
    }));

    form.querySelectorAll('[data-name]').forEach((b) => b.addEventListener('click', () => {
      const n = $('name'), t = $('title');
      if (n) n.value = b.getAttribute('data-name');
      if (t && state.type === 'individual') t.value = b.getAttribute('data-title');
      // A sample is a whole person: email, and the cell and fax lines it has (555 numbers, not real).
      const e = $('email');
      if (e && uses('email')) e.value = b.getAttribute('data-user') + '@' + (e.value.split('@')[1] || 'guardianofthehighways.com');
      ['cell', 'fax'].forEach((f) => {
        if (!uses(f)) return;
        const d = b.getAttribute('data-' + f) || '';
        state.opt[f] = !!d;
        setPhone($(f === 'cell' ? 'phoneCell' : 'phoneFax'), d);
      });
      applyType();
      setMsg('');
      update();
    }));

    const approve = $('approve');
    if (approve) approve.addEventListener('click', () => {
      const v = readForm();
      const cards = (v.packs * 500).toLocaleString('en-US');
      if (v.type !== 'terminal' && !v.name) { setMsg('Enter a name before adding the cards to the cart.'); return; }
      if (!v.main) { setMsg('Enter a main phone number before adding the cards to the cart.'); return; }
      const what = v.type === 'terminal' ? cards + ' ' + v.loc.city + ' terminal cards' : cards + ' cards for ' + v.name;
      setMsg('In the live store, ' + what + ' go into the cart exactly as shown here. This demo sends nothing.');
    });
  }

  let currentSide = 'front';
  let repaint = null;  // set by wireTilt so a flip reaches onFrame
  let showSide = null; // set by wireViewer
  let setRestTilt = null; // set by wireTilt

  // The turn's easing, cubic-bezier(0.45, 0, 0.25, 1), so the shadow can follow the card.
  function flipEase(x) {
    const bez = (t, a, b) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (bez(m, 0.45, 0.25) < x) lo = m; else hi = m; }
    return bez((lo + hi) / 2, 0, 1);
  }

  function wireViewer() {
    const flipper = $('flipper'), stage = $('stage'), front = $('showFront'), back = $('showBack');
    const fFace = $('faceFront'), bFace = $('faceBack');
    let lift = null, dip = null;
    // While the card turns it rises toward the viewer and its shadow softens, then it settles back down.
    function liftDuringTurn() {
      if (!flipper || !flipper.animate) return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const raw = getComputedStyle(flipper).getPropertyValue('--flip-duration').trim();
      const ms = raw.endsWith('ms') ? parseFloat(raw) : parseFloat(raw) * 1000;
      const duration = ms > 0 ? ms : 820;
      const height = Math.round(flipper.offsetWidth * 0.035);
      const from = getComputedStyle(flipper).translate;
      if (lift) lift.cancel();
      lift = flipper.animate(
        [{ translate: from === 'none' ? '0 0 0' : from }, { translate: '0 0 ' + height + 'px', offset: 0.5 }, { translate: '0 0 0' }],
        { duration: duration, easing: 'cubic-bezier(0.45, 0, 0.25, 1)' });
      // The shadow turns with the card (editor.css), so it narrows to the
      // card's edge-on width in perspective; it also softens while the card
      // is lifted and returns as it settles.
      const shadow = stage && stage.querySelector('.card-shadow');
      if (shadow && shadow.animate) {
        if (dip) dip.cancel();
        const frames = [];
        for (let i = 0; i <= 24; i++) {
          const p = i / 24, w = Math.abs(Math.cos(Math.PI * flipEase(p)));
          frames.push({ offset: p, opacity: (0.45 + 0.55 * w).toFixed(4) });
        }
        dip = shadow.animate(frames, { duration: duration, easing: 'linear' });
      }
    }
    function show(isBack, instant) {
      if (instant && flipper) {
        flipper.classList.add('no-anim');
        if (stage) stage.classList.add('no-anim');
      } else if ((currentSide === 'back') !== isBack) liftDuringTurn();
      currentSide = isBack ? 'back' : 'front';
      if (flipper) flipper.classList.toggle('is-back', isBack);
      if (stage) stage.classList.toggle('is-back', isBack);
      if (front) front.setAttribute('aria-pressed', String(!isBack));
      if (back) back.setAttribute('aria-pressed', String(isBack));
      if (fFace) fFace.setAttribute('aria-hidden', String(isBack));
      if (bFace) bFace.setAttribute('aria-hidden', String(!isBack));
      if (repaint) repaint();
      if (instant && flipper) {
        void flipper.offsetWidth;
        requestAnimationFrame(() => { flipper.classList.remove('no-anim'); if (stage) stage.classList.remove('no-anim'); });
      }
    }
    showSide = show;
    if (front) front.addEventListener('click', () => show(false));
    if (back) back.addEventListener('click', () => show(true));

    // The card is a picture: nothing on it can be dragged out.
    if (stage) stage.addEventListener('dragstart', (e) => e.preventDefault());
  }

  /* ---------- Tilt engine ---------- */

  function wireTilt() {
    const stage = $('stage'), wrap = $('cardWrap'), card = $('card'), flipper = $('flipper');
    if (!stage || !wrap || !card) return;
    const mm = (q) => (window.matchMedia ? window.matchMedia(q) : { matches: false });
    const finePointer = mm('(hover: hover) and (pointer: fine)');
    const reduced = mm('(prefers-reduced-motion: reduce)');
    const allowed = () => finePointer.matches && !reduced.matches;

    // Current (eased) and target values.
    const t = { nx: 0, ny: 0, px: 0.5, py: 0.5, over: 0, raf: 0, last: 0, depth: 0, width: 0 };
    const goal = { nx: 0, ny: 0, px: 0.5, py: 0.5, over: 0 };
    const KEYS = ['nx', 'ny', 'px', 'py', 'over'];

    function paint(moving) {
      const tiltX = CFG.restX - t.ny * CFG.maxTilt;
      const tiltY = CFG.restY + t.nx * CFG.maxTilt;
      card.style.transform = 'rotateX(' + tiltX.toFixed(3) + 'deg) rotateY(' + tiltY.toFixed(3) + 'deg)';
      const s = stage.style;
      s.setProperty('--tilt-x', tiltX.toFixed(3) + 'deg');
      s.setProperty('--tilt-y', tiltY.toFixed(3) + 'deg');
      s.setProperty('--tilt-nx', t.nx.toFixed(4));
      s.setProperty('--tilt-ny', t.ny.toFixed(4));
      s.setProperty('--pointer-x', t.px.toFixed(4));
      s.setProperty('--pointer-y', t.py.toFixed(4));
      s.setProperty('--pointer-over', t.over.toFixed(4));
      if (CFG.onFrame) {
        try {
          CFG.onFrame({
            tiltX: tiltX, tiltY: tiltY, nx: t.nx, ny: t.ny, pointerX: t.px, pointerY: t.py, over: t.over,
            side: currentSide, moving: !!moving, reducedMotion: !allowed(),
            depth: t.depth, width: t.width, stage: stage, wrap: wrap, card: card, flipper: flipper
          });
        } catch (e) { if (window.console) console.warn('STAGING.onFrame failed:', e); }
      }
    }
    repaint = () => paint(!!t.raf);

    function step(now) {
      t.raf = 0;
      const dt = t.last ? Math.min(64, now - t.last) : 16.7;
      t.last = now;
      const k = 1 - Math.pow(1 - CFG.ease, dt / 16.7);
      let done = true;
      KEYS.forEach((key) => {
        t[key] += (goal[key] - t[key]) * k;
        if (Math.abs(goal[key] - t[key]) < 0.0008) t[key] = goal[key];
        else done = false;
      });
      if (done) t.last = 0;
      else t.raf = requestAnimationFrame(step);
      paint(!done);
    }
    function kick() { if (!t.raf) t.raf = requestAnimationFrame(step); }
    // The pose the card returns to. A ?tilt=nx,ny link holds the card as if
    // the pointer were there, so a tilted state can be shown and captured.
    const home = { nx: 0, ny: 0, px: 0.5, py: 0.5, over: 0 };
    setRestTilt = (nx, ny) => {
      home.nx = nx; home.ny = ny;
      home.px = 0.5 + nx * 0.5; home.py = 0.5 + ny * 0.5;
      home.over = (nx || ny) ? 1 : 0;
      rest(true);
    };
    function rest(instant) {
      KEYS.forEach((key) => { goal[key] = home[key]; });
      stage.classList.remove('is-pointer-over');
      if (instant) {
        if (t.raf) cancelAnimationFrame(t.raf);
        t.raf = 0; t.last = 0;
        KEYS.forEach((key) => { t[key] = goal[key]; });
        paint(false);
      } else kick();
    }

    // Card thickness follows the card's width.
    function size() {
      const w = wrap.offsetWidth || 0;
      if (!w) return;
      t.width = w;
      t.depth = w * CFG.depth;
      stage.style.setProperty('--card-width', w.toFixed(1) + 'px');
      stage.style.setProperty('--card-depth', t.depth.toFixed(2) + 'px');
      paint(!!t.raf);
    }
    if (window.ResizeObserver) {
      try { new ResizeObserver(size).observe(wrap); } catch (e) { window.addEventListener('resize', size); }
    } else {
      window.addEventListener('resize', size);
    }

    // Tilt reaches its limit when the pointer reaches the edge of the stage.
    stage.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' || !allowed()) return;
      const sr = stage.getBoundingClientRect(), cr = wrap.getBoundingClientRect();
      if (!sr.width || !sr.height || !cr.width || !cr.height) return;
      const cl = (n, a, b) => Math.max(a, Math.min(b, n));
      const cx = sr.left + sr.width / 2, cy = sr.top + sr.height / 2;  // the same range everywhere on the stage
      goal.nx = cl((e.clientX - cx) / (sr.width / 2), -1, 1);
      goal.ny = cl((e.clientY - cy) / (sr.height / 2), -1, 1);
      goal.px = cl((e.clientX - cr.left) / cr.width, 0, 1);
      goal.py = cl((e.clientY - cr.top) / cr.height, 0, 1);
      goal.over = 1;
      stage.classList.add('is-pointer-over');
      kick();
    });
    stage.addEventListener('pointerleave', () => rest(false));
    // Leaving the page or the window also counts as leaving the stage.
    document.addEventListener('pointerout', (e) => { if (!e.relatedTarget) rest(false); });
    document.documentElement.addEventListener('mouseleave', () => rest(false));
    window.addEventListener('blur', () => rest(false));

    const onChange = () => {
      stage.classList.toggle('tilt-enabled', allowed());
      if (!allowed()) rest(true);
    };
    [finePointer, reduced].forEach((q) => {
      if (q.addEventListener) q.addEventListener('change', onChange);
      else if (q.addListener) q.addListener(onChange);
    });
    stage.classList.toggle('tilt-enabled', allowed());
    size();
    paint(false);
  }

  /* ---------- Fonts: measure again once the real faces arrive ---------- */

  function refresh() { calibrate(); update(); }

  function wireFonts() {
    const fonts = document.fonts;
    if (!fonts) return;
    try {
      if (fonts.ready) fonts.ready.then(refresh, () => {});
      if (fonts.addEventListener) fonts.addEventListener('loadingdone', refresh);
      if (fonts.load) {
        Promise.all([
          '700 100px "Times New Roman"',
          'italic 400 100px "Times New Roman"',
          '400 100px "Crimson Pro"'
        ].map((f) => fonts.load(f).catch(() => null))).then(refresh, () => {});
      }
    } catch (e) { /* fonts API unavailable: fallback sizes and first measurement stand */ }
  }

  /* ---------- URL parameters: every state worth showing can be linked ----------
     type=individual|driver|terminal   side=front|back   location=wpb|psl
     safe=1   packs=1..5   sample=short|typical|long|two
     cell=digits   fax=digits
     action=approve   tilt=nx,ny (each -1..1) */

  function applyParams() {
    let p;
    try { p = new URLSearchParams(window.location.search); } catch (e) { return; }
    const type = p.get('type');
    if (type && TYPE_FIELDS[type]) {
      const r = document.querySelector('input[name="cardType"][value="' + type + '"]');
      if (r && !r.checked) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    const loc = { wpb: 'wpb', 'west-palm-beach': 'wpb', psl: 'psl', 'port-st-lucie': 'psl' }[p.get('location') || ''];
    if (loc && DD.location) DD.location.set(loc);
    const packs = p.get('packs');
    if (packs && /^[1-5]$/.test(packs)) setPacks(parseInt(packs, 10), 'code');
    // cell=... / fax=... open that line filled, e.g. ?cell=7725550123
    [['cell', 'phoneCell'], ['fax', 'phoneFax']].forEach((f) => {
      const d = digitsOf(p.get(f[0]));
      if (!d || !uses(f[0])) return;
      state.opt[f[0]] = true;
      setPhone($(f[1]), d);
      applyType();
      update();
    });
    const sample = p.get('sample');
    if (sample) {
      const b = document.querySelector('[data-sample="' + sample + '"]');
      if (b) b.click();
    }
    if (/^(1|on|true)$/.test(p.get('safe') || '')) { const w = $('cardWrap'); if (w) w.classList.add('show-safe'); }
    if (p.get('side') === 'back' && showSide) showSide(true, true);
    const tilt = (p.get('tilt') || '').split(',').map(parseFloat);
    if (tilt.length === 2 && tilt.every(isFinite) && setRestTilt) {
      const cl = (n) => Math.max(-1, Math.min(1, n));
      setRestTilt(cl(tilt[0]), cl(tilt[1]));
    }
    if (p.get('action') === 'approve') { const b = $('approve'); if (b) b.click(); }
  }

  /* ---------- Form cut: only when the window cannot hold every field ----------
     On a laptop window the whole form shows at once and nothing scrolls. In a
     window too short or narrow for it, the form scrolls, and at rest its
     visible part ends in the space between two fields, never across one: the
     form column is shortened to the bottom of the last whole field, and Add
     to cart follows it. */

  function wireFormCut() {
    const panel = document.querySelector('.panel');
    if (!panel) return;
    const GAP = 12;
    function place() {
      panel.style.removeProperty('max-height');
      panel.classList.remove('is-cut');
      if (getComputedStyle(panel).overflowY !== 'auto') return;
      if (panel.scrollHeight <= panel.clientHeight + 1) return;
      panel.classList.add('is-cut');   // shows a scrollbar, so the rest of the form is signposted
      const end = panel.clientHeight;
      const base = panel.getBoundingClientRect().top - panel.scrollTop;
      const span = (a, b) => [a.getBoundingClientRect().top - base, (b || a).getBoundingClientRect().bottom - base];
      const units = [];
      panel.querySelectorAll('.row > .field, .fit-row > .label, .samples > button, .domains, .phones .sub, .phones .adds, .field-error, .proposal:not([hidden])').forEach((el) => {
        if (el.getClientRects().length) units.push(span(el));
      });
      // A heading goes with the first control under it, so it is never left alone.
      panel.querySelectorAll('h2').forEach((h) => {
        const next = h.nextElementSibling;
        const first = next && [...next.querySelectorAll('input, .dropdown-button')].find((el) => el.getClientRects().length);
        units.push(span(h, first || h));
      });
      panel.querySelectorAll('.group > .field:not(.phones-field)').forEach((f) => {
        const l = f.querySelector('label'), i = f.querySelector('input');
        if (l && i) units.push(span(l, i));
      });
      // Raise the cut above anything it would cross.
      let cut = end - GAP;
      for (let moved = true; moved;) {
        moved = false;
        units.forEach((u) => { if (u[0] < cut && u[1] > cut) { cut = u[0]; moved = true; } });
      }
      const above = units.filter((u) => u[1] <= cut).map((u) => u[1]);
      if (!above.length) return;
      panel.style.maxHeight = Math.ceil(Math.max(...above) + GAP) + 'px';
    }
    let raf = 0;
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };
    window.addEventListener('resize', schedule);
    ['input', 'change', 'click'].forEach((t) => document.addEventListener(t, schedule));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule, () => {});
    place();
  }

  function init() {
    if (!$('stage')) document.body.insertAdjacentHTML('afterbegin', TEMPLATE);
    try { calibrate(); } catch (e) { /* keep fallback sizes */ }
    const steps = [wireForm, applyType, wireViewer, wireTilt, update, () => setMsg(''), applyParams, wireFonts, wireFormCut];
    steps.forEach((fn) => {
      try { fn(); } catch (e) { if (window.console) console.warn('Editor setup step failed:', e); }
    });
    setTimeout(refresh, 1500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
