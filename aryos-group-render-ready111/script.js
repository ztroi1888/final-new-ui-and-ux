/* ==========================================================================
   ARYOS GROUP — script.js
   Vanilla JS, no dependencies, no backend.
   Contents:
     1. Helpers
     2. Sample data (jobs + visa records)
     3. Header & navigation
     4. Hero background video
     5. Jobs: render, filter, save, apply
     6. Visa status lookup
     7. Contact form
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     0. Configuration

     Client files are created and updated entirely in the Telegram bot. The
     website only READS them, through this endpoint — see bot/README.md. When
     you run everything on one PC with start.bat this is set automatically
     (see just below), so you can normally leave it empty.

     Leave it empty and the visa page falls back to the four built-in demo
     records, so the site still works before the bot is running.

     NEVER put the bot token in this file. Everything here is public: any
     visitor can read it with View Source. The token lives with the bot only.
     ------------------------------------------------------------------------ */
  /* The hosted app serves the website and /status from the same origin.
     This avoids localhost and cross-origin dependencies. */
  var STATUS_API = '/status';

  /* Vacancies are created and edited in the Telegram bot and published here.
     If the endpoint is unreachable — the site opened straight from disk, or
     the bot is down — the built-in sample listings below are used instead, so
     the jobs page is never empty. */
  var JOBS_API = '/jobs';

  /* ------------------------------------------------------------------------
     1. Helpers
     ------------------------------------------------------------------------ */
  var $  = function (sel, ctx) { return (ctx || document).querySelector(sel); };
  var $$ = function (sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); };

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatDate(iso) {
    var parts = iso.split('-');
    var months = ['January', 'February', 'March', 'April', 'May', 'June',
                  'July', 'August', 'September', 'October', 'November', 'December'];
    return Number(parts[2]) + ' ' + months[Number(parts[1]) - 1] + ' ' + parts[0];
  }

  /* localStorage is wrapped: it throws in private mode on some browsers. */
  var store = {
    get: function (key, fallback) {
      try {
        var raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    }
  };

  /* ------------------------------------------------------------------------
     1b. Motion utilities

     Every animation in the site funnels through here so that one check —
     prefers-reduced-motion — can switch the whole thing off. `motionOK()` is
     read live rather than cached, so toggling the OS setting takes effect
     without a reload.
     ------------------------------------------------------------------------ */
  function motionOK() { return !reduceMotion.matches; }

  /* Marks the document so CSS can un-hide [data-reveal] when JS is missing. */
  document.documentElement.classList.remove('no-js');

  /* --- Toasts ------------------------------------------------------------- */
  var toastBox = null;

  function toast(message, kind) {
    if (!toastBox) {
      toastBox = document.createElement('div');
      toastBox.className = 'toasts';
      toastBox.setAttribute('role', 'status');
      toastBox.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastBox);
    }

    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' toast--' + kind : '');
    el.innerHTML = '<span class="toast__dot" aria-hidden="true"></span><span>' +
                   escapeHtml(message) + '</span>';
    toastBox.appendChild(el);

    var life = window.setTimeout(dismiss, 3200);
    el.addEventListener('click', dismiss);

    function dismiss() {
      window.clearTimeout(life);
      if (!el.parentNode) return;
      el.classList.add('is-out');
      window.setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, motionOK() ? 240 : 0);
    }
  }

  /* --- Scroll reveal ------------------------------------------------------ */
  /* One observer for the whole page. Elements reveal once and are then
     unobserved, so scrolling back up never replays them. */
  var revealObserver = null;

  function observeReveals(root) {
    var targets = $$('[data-reveal]', root || document)
      .filter(function (el) { return !el.classList.contains('is-in'); });

    if (!targets.length) return;

    if (!('IntersectionObserver' in window) || !motionOK()) {
      targets.forEach(function (el) { el.classList.add('is-in', 'is-settled'); });
      return;
    }

    if (!revealObserver) {
      revealObserver = new IntersectionObserver(function (entries, obs) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var el = entry.target;
          el.classList.add('is-in');
          obs.unobserve(el);
          /* Drop will-change once the transition has finished. */
          window.setTimeout(function () { el.classList.add('is-settled'); }, 900);
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    }

    targets.forEach(function (el) {
      /* Anything already on screen at load reveals immediately rather than
         waiting for a scroll that may never happen on short pages. */
      var box = el.getBoundingClientRect();
      if (box.top < window.innerHeight * 0.92 && box.bottom > 0) {
        el.classList.add('is-in');
        window.setTimeout(function () { el.classList.add('is-settled'); }, 900);
        return;
      }
      revealObserver.observe(el);
    });
  }

  /* Applies the stagger delay declared with data-reveal-group on a parent. */
  function applyStagger(container, step) {
    var kids = $$('[data-reveal]', container);
    kids.forEach(function (el, i) {
      el.style.setProperty('--reveal-delay', (i * (step || 70)) + 'ms');
    });
  }

  /* --- Ripple ------------------------------------------------------------- */
  function initRipples() {
    document.addEventListener('pointerdown', function (e) {
      var btn = e.target.closest('.btn');
      if (!btn || !motionOK()) return;

      var rect = btn.getBoundingClientRect();
      var size = Math.max(rect.width, rect.height);
      var span = document.createElement('span');
      span.className = 'ripple';
      span.style.width = span.style.height = size + 'px';
      span.style.left = (e.clientX - rect.left - size / 2) + 'px';
      span.style.top  = (e.clientY - rect.top  - size / 2) + 'px';
      btn.appendChild(span);
      window.setTimeout(function () {
        if (span.parentNode) span.parentNode.removeChild(span);
      }, 640);
    }, { passive: true });
  }

  /* --- Scroll progress + back to top -------------------------------------- */
  function initScrollUi() {
    var progress = document.createElement('div');
    progress.className = 'scroll-progress';
    progress.setAttribute('aria-hidden', 'true');
    var bar = document.createElement('div');
    bar.className = 'scroll-progress__bar';
    progress.appendChild(bar);
    document.body.appendChild(progress);

    var toTop = document.createElement('button');
    toTop.type = 'button';
    toTop.className = 'to-top';
    toTop.setAttribute('aria-label', 'Back to top');
    toTop.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>';
    document.body.appendChild(toTop);

    toTop.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: motionOK() ? 'smooth' : 'auto' });
    });

    var ticking = false;
    function update() {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var ratio = max > 0 ? Math.min(window.scrollY / max, 1) : 0;
      bar.style.transform = 'scaleX(' + ratio + ')';
      toTop.classList.toggle('is-visible', window.scrollY > window.innerHeight * 0.7);
      ticking = false;
    }
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(update);
    }, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    update();
  }

  /* --- Count up ----------------------------------------------------------- */
  /* Animates 0 → target. Falls back to setting the value outright when the
     visitor prefers reduced motion. */
  function countUp(el, target, render, duration) {
    if (!motionOK()) { el.textContent = render(target); return; }

    var start = null;
    var ms = duration || 900;

    function frame(now) {
      if (start === null) start = now;
      var p = Math.min((now - start) / ms, 1);
      var eased = 1 - Math.pow(1 - p, 3);           /* easeOutCubic */
      el.textContent = render(Math.round(target * eased));
      if (p < 1) window.requestAnimationFrame(frame);
    }
    window.requestAnimationFrame(frame);
  }

  /* --- Scrolling ----------------------------------------------------------- */
  /* Wrapped because scrollIntoView options are ignored on older browsers and
     the method itself is missing in a few embedded webviews. Never let a
     convenience scroll break the step that follows it. */
  function scrollToEl(el) {
    if (!el || !el.scrollIntoView) return;
    try {
      el.scrollIntoView({ behavior: motionOK() ? 'smooth' : 'auto', block: 'center' });
    } catch (e) {
      el.scrollIntoView();
    }
  }

  /* --- Button busy state --------------------------------------------------- */
  function setBusy(btn, busy) {
    if (!btn) return;
    btn.classList.toggle('is-busy', !!busy);
    btn.disabled = !!busy;
    if (busy) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
  }

  /* ------------------------------------------------------------------------
     2. Sample data
     ------------------------------------------------------------------------ */

  /* Job listings. `salaryUsd` is the monthly minimum converted to USD and is
     used only by the salary filter; `salary` is what the card displays.
     `region` groups the country cards on the homepage. */
  var JOBS = [
    {
      id: 'ARY-1042',
      title: 'Construction Worker',
      country: 'Germany',
      city: 'Berlin',
      region: 'Europe',
      category: 'Construction',
      salary: '€2,300 – €2,700 / month',
      salaryUsd: 2480,
      hours: '40 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Work permit sponsored', 'Housing assistance'],
      desc: 'General site work for a residential building contractor: formwork, concrete pouring and site preparation. Basic German is an advantage but not required at start.',
      posted: '3 days ago'
    },
    {
      id: 'ARY-1043',
      title: 'CNC Machine Operator',
      country: 'Germany',
      city: 'Munich',
      region: 'Europe',
      category: 'Technical & Trades',
      salary: '€2,600 – €3,100 / month',
      salaryUsd: 2800,
      hours: '38 hrs / week · two shifts',
      type: 'Full-time',
      tags: ['Work permit sponsored', 'Paid training'],
      desc: 'Setting and running CNC lathes and milling machines for an automotive supplier. Technical certificate and two years of workshop experience required.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1051',
      title: 'Warehouse Assistant',
      country: 'Poland',
      city: 'Poznań',
      region: 'Europe',
      category: 'Logistics',
      salary: '€1,150 – €1,400 / month',
      salaryUsd: 1240,
      hours: '40 hrs / week · day and night shifts',
      type: 'Full-time',
      tags: ['Shared accommodation', 'Overtime paid'],
      desc: 'Order picking, scanning and packing in a distribution centre. Forklift licence is a plus; training is provided in the first two weeks.',
      posted: '5 days ago'
    },
    {
      id: 'ARY-1052',
      title: 'Welder MIG/MAG',
      country: 'Poland',
      city: 'Wrocław',
      region: 'Europe',
      category: 'Technical & Trades',
      salary: '€1,400 – €1,750 / month',
      salaryUsd: 1510,
      hours: '40 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Accommodation provided', 'Trade test on arrival'],
      desc: 'Steel structure fabrication for an industrial workshop. Certificate 135 or 136 preferred; a practical trade test is arranged in Erbil before travel.',
      posted: '4 days ago'
    },
    {
      id: 'ARY-1061',
      title: 'Order Picker — Distribution',
      country: 'Netherlands',
      city: 'Rotterdam',
      region: 'Europe',
      category: 'Logistics',
      salary: '€2,100 – €2,450 / month',
      salaryUsd: 2270,
      hours: '38 hrs / week · rotating shifts',
      type: 'Full-time',
      tags: ['Housing arranged', 'Transport to site', 'Health insurance'],
      desc: 'Voice-picking and pallet building in a large retail distribution centre. No experience required; a two-week paid induction is included.',
      posted: '2 days ago'
    },
    {
      id: 'ARY-1062',
      title: 'Greenhouse Horticulture Worker',
      country: 'Netherlands',
      city: 'Westland',
      region: 'Europe',
      category: 'Agriculture & Food',
      salary: '€2,000 – €2,300 / month',
      salaryUsd: 2160,
      hours: '40 hrs / week · Monday to Saturday',
      type: 'Full-time',
      tags: ['Housing arranged', 'Seasonal bonus'],
      desc: 'Planting, harvesting and quality sorting in climate-controlled greenhouses. Physically active outdoor-style work; English at basic level is enough.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1071',
      title: 'Warehouse Operative',
      country: 'Belgium',
      city: 'Antwerp',
      region: 'Europe',
      category: 'Logistics',
      salary: '€2,150 – €2,500 / month',
      salaryUsd: 2320,
      hours: '38 hrs / week · early and late shifts',
      type: 'Full-time',
      tags: ['Meal vouchers', 'Transport allowance'],
      desc: 'Goods receiving, replenishment and dispatch for a port logistics operator. Reach-truck licence is an advantage and can be obtained on site.',
      posted: '6 days ago'
    },
    {
      id: 'ARY-1072',
      title: 'Hotel Housekeeping',
      country: 'Belgium',
      city: 'Brussels',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€1,950 – €2,200 / month',
      salaryUsd: 2100,
      hours: '38 hrs / week · rotating rota',
      type: 'Full-time',
      tags: ['Uniform and meals', 'Language course'],
      desc: 'Room cleaning and floor service in a city business hotel. Suitable for candidates with hotel or cleaning experience and basic English or French.',
      posted: '3 days ago'
    },
    {
      id: 'ARY-1081',
      title: 'Agricultural Harvest Worker',
      country: 'Spain',
      city: 'Valencia',
      region: 'Europe',
      category: 'Agriculture & Food',
      salary: '€1,300 – €1,600 / month',
      salaryUsd: 1400,
      hours: '40 hrs / week · Monday to Saturday',
      type: 'Seasonal',
      tags: ['Accommodation provided', 'Seasonal contract'],
      desc: 'Citrus and vegetable harvesting, grading and packing for an export cooperative. Season runs roughly eight months with renewal for reliable workers.',
      posted: '4 days ago'
    },
    {
      id: 'ARY-1082',
      title: 'Kitchen Assistant',
      country: 'Spain',
      city: 'Barcelona',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€1,400 – €1,700 / month',
      salaryUsd: 1510,
      hours: '40 hrs / week · split shifts',
      type: 'Full-time',
      tags: ['Meals included', 'Permanent contract'],
      desc: 'Preparation, plating support and kitchen hygiene in a busy restaurant group. Previous kitchen experience preferred; Spanish is taught on the job.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1091',
      title: 'Hotel Housekeeper',
      country: 'Portugal',
      city: 'Lisbon',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€960 – €1,150 / month',
      salaryUsd: 1040,
      hours: '40 hrs / week · rotating rota',
      type: 'Full-time',
      tags: ['Accommodation support', 'Meals on shift'],
      desc: 'Guest room and public area cleaning for a hotel group in the city centre. Entry-level role with structured training in the first month.',
      posted: '2 days ago'
    },
    {
      id: 'ARY-1092',
      title: 'Construction Finisher',
      country: 'Portugal',
      city: 'Porto',
      region: 'Europe',
      category: 'Construction',
      salary: '€1,050 – €1,300 / month',
      salaryUsd: 1130,
      hours: '40 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Work permit sponsored', 'Tools provided'],
      desc: 'Plastering, tiling and painting on residential renovation projects. Three years of finishing-trade experience and references are required.',
      posted: '5 days ago'
    },
    {
      id: 'ARY-1101',
      title: 'Restaurant Waiter',
      country: 'Italy',
      city: 'Milan',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€1,450 – €1,750 / month',
      salaryUsd: 1560,
      hours: '40 hrs / week · split shifts',
      type: 'Full-time',
      tags: ['Meals and uniform', 'Tips shared'],
      desc: 'Table service in a mid-range restaurant near the centre. Conversational English required; Italian lessons are offered during the first six months.',
      posted: '3 days ago'
    },
    {
      id: 'ARY-1102',
      title: 'Truck Driver — Category CE',
      country: 'Italy',
      city: 'Verona',
      region: 'Europe',
      category: 'Logistics',
      salary: '€1,900 – €2,300 / month',
      salaryUsd: 2050,
      hours: '45 hrs / week · national routes',
      type: 'Full-time',
      tags: ['Licence conversion support', 'Nights paid separately'],
      desc: 'Regional and national distribution runs for a food logistics company. CE licence and digital tachograph card required; conversion is supported.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1111',
      title: 'Hotel Housekeeping — Season',
      country: 'Greece',
      city: 'Heraklion, Crete',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€900 – €1,150 / month',
      salaryUsd: 970,
      hours: '40 hrs / week · six days',
      type: 'Seasonal',
      tags: ['Accommodation and meals', 'Return flight after season'],
      desc: 'Seasonal resort role from April to October. Room cleaning and linen service, with accommodation and meals provided on the property.',
      posted: '6 days ago'
    },
    {
      id: 'ARY-1112',
      title: 'Chef de Partie',
      country: 'Greece',
      city: 'Athens',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€1,250 – €1,550 / month',
      salaryUsd: 1350,
      hours: '40 hrs / week · rotating shifts',
      type: 'Full-time',
      tags: ['Accommodation support', 'Permanent contract'],
      desc: 'Section chef in a hotel restaurant kitchen. Minimum three years in a professional kitchen and one recognised culinary qualification.',
      posted: '4 days ago'
    },
    {
      id: 'ARY-1121',
      title: 'Hotel Breakfast Service',
      country: 'Austria',
      city: 'Vienna',
      region: 'Europe',
      category: 'Hospitality',
      salary: '€1,900 – €2,200 / month',
      salaryUsd: 2050,
      hours: '40 hrs / week · early shifts',
      type: 'Full-time',
      tags: ['Staff accommodation', 'German course paid'],
      desc: 'Buffet setup, guest service and clearing in a four-star hotel. Early start suits candidates who prefer finishing by mid-afternoon.',
      posted: '2 days ago'
    },
    {
      id: 'ARY-1122',
      title: 'Carpenter',
      country: 'Austria',
      city: 'Salzburg',
      region: 'Europe',
      category: 'Construction',
      salary: '€2,400 – €2,800 / month',
      salaryUsd: 2590,
      hours: '39 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Work permit sponsored', 'Tools and PPE provided'],
      desc: 'Timber frame and interior fit-out work for a regional construction firm. Trade certificate and four years of experience required.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1131',
      title: 'Nurse — Elderly Care',
      country: 'Sweden',
      city: 'Malmö',
      region: 'Europe',
      category: 'Healthcare',
      salary: '€2,900 – €3,400 / month',
      salaryUsd: 3130,
      hours: '38 hrs / week · planned rota',
      type: 'Full-time',
      tags: ['Licence recognition support', 'Language course included'],
      desc: 'Care home role for qualified nurses. Daily care, medication and family contact. Aryos Group supports the diploma recognition and registration process.',
      posted: '2 days ago'
    },
    {
      id: 'ARY-1132',
      title: 'Cleaner — Facility Services',
      country: 'Sweden',
      city: 'Stockholm',
      region: 'Europe',
      category: 'Cleaning & Facilities',
      salary: '€2,200 – €2,500 / month',
      salaryUsd: 2370,
      hours: '38 hrs / week · daytime',
      type: 'Full-time',
      tags: ['Permanent contract', 'Transport card'],
      desc: 'Office and school cleaning on a fixed daytime route. Entry-level position with a permanent contract after a six-month probation period.',
      posted: '5 days ago'
    },
    {
      id: 'ARY-1141',
      title: 'Construction Carpenter',
      country: 'Norway',
      city: 'Oslo',
      region: 'Europe',
      category: 'Construction',
      salary: 'NOK 38,000 – 44,000 / month',
      salaryUsd: 3500,
      hours: '37.5 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Housing arranged', 'Travel paid twice a year'],
      desc: 'Formwork and timber construction on commercial projects. Recognised trade certificate and four years of documented experience required.',
      posted: '3 days ago'
    },
    {
      id: 'ARY-1142',
      title: 'Fish Processing Operative',
      country: 'Norway',
      city: 'Bergen',
      region: 'Europe',
      category: 'Agriculture & Food',
      salary: 'NOK 32,000 – 36,000 / month',
      salaryUsd: 2950,
      hours: '37.5 hrs / week · two shifts',
      type: 'Full-time',
      tags: ['Accommodation provided', 'Cold-weather gear supplied'],
      desc: 'Filleting, trimming and packing on a processing line. No experience required; work is in a chilled environment and physically steady.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1151',
      title: 'Cleaner — Facility Services',
      country: 'Finland',
      city: 'Helsinki',
      region: 'Europe',
      category: 'Cleaning & Facilities',
      salary: '€2,100 – €2,400 / month',
      salaryUsd: 2270,
      hours: '37.5 hrs / week · daytime',
      type: 'Full-time',
      tags: ['Permanent contract', 'Finnish course included'],
      desc: 'Daily cleaning of offices and public buildings on a fixed route. Reliable entry-level work with a clear path to a permanent contract.',
      posted: '4 days ago'
    },
    {
      id: 'ARY-1152',
      title: 'Welder TIG',
      country: 'Finland',
      city: 'Tampere',
      region: 'Europe',
      category: 'Technical & Trades',
      salary: '€2,500 – €2,900 / month',
      salaryUsd: 2700,
      hours: '38 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['Work permit sponsored', 'Trade test on arrival'],
      desc: 'Stainless steel welding for a machinery manufacturer. TIG certificate and three years of experience with thin-wall material required.',
      posted: '6 days ago'
    },
    {
      id: 'ARY-1161',
      title: 'Warehouse Operative',
      country: 'United Kingdom',
      city: 'Manchester',
      region: 'Europe',
      category: 'Logistics',
      salary: '£1,950 – £2,250 / month',
      salaryUsd: 2470,
      hours: '40 hrs / week · four-on four-off',
      type: 'Full-time',
      tags: ['Skilled Worker sponsorship', 'Overtime at 1.5x'],
      desc: 'Picking, packing and loading for a national retailer. Sponsorship is provided by the employer; English at B1 level is required for the visa.',
      posted: '2 days ago'
    },
    {
      id: 'ARY-1162',
      title: 'Care Assistant',
      country: 'United Kingdom',
      city: 'London',
      region: 'Europe',
      category: 'Healthcare',
      salary: '£2,100 – £2,450 / month',
      salaryUsd: 2660,
      hours: '37.5 hrs / week · rotating rota',
      type: 'Full-time',
      tags: ['Health and Care visa', 'Training paid'],
      desc: 'Supporting residents with daily living in a care home. The employer holds a Health and Care Worker sponsor licence; B1 English is required.',
      posted: '1 week ago'
    },
    {
      id: 'ARY-1171',
      title: 'Commercial Electrician',
      country: 'USA',
      city: 'Houston, TX',
      region: 'North America',
      category: 'Technical & Trades',
      salary: '$3,800 – $4,600 / month',
      salaryUsd: 3800,
      hours: '40 hrs / week · overtime available',
      type: 'Full-time',
      tags: ['H-2B sponsorship', 'Relocation allowance'],
      desc: 'Conduit, panel and lighting installation on commercial fit-outs. Five years of experience and a recognised electrical certificate required.',
      posted: '3 days ago'
    },
    {
      id: 'ARY-1172',
      title: 'CDL Truck Driver',
      country: 'USA',
      city: 'Chicago, IL',
      region: 'North America',
      category: 'Logistics',
      salary: '$4,200 – $5,200 / month',
      salaryUsd: 4200,
      hours: 'Regional routes · home weekly',
      type: 'Full-time',
      tags: ['Licence conversion support', 'Per diem paid'],
      desc: 'Regional freight for a national carrier. Class A licence conversion and the required medical certificate are arranged before travel.',
      posted: '5 days ago'
    },
    {
      id: 'ARY-1181',
      title: 'Heavy Duty Mechanic',
      country: 'Canada',
      city: 'Calgary, AB',
      region: 'North America',
      category: 'Technical & Trades',
      salary: 'CAD 5,200 – 6,000 / month',
      salaryUsd: 3800,
      hours: '40 hrs / week · Monday to Friday',
      type: 'Full-time',
      tags: ['LMIA sponsorship', 'Permanent residence pathway'],
      desc: 'Servicing and repairing heavy equipment for a fleet operator. Red Seal equivalency support is provided for experienced mechanics.',
      posted: '4 days ago'
    },
    {
      id: 'ARY-1182',
      title: 'Long-Haul Truck Driver',
      country: 'Canada',
      city: 'Toronto, ON',
      region: 'North America',
      category: 'Logistics',
      salary: 'CAD 4,600 – 5,400 / month',
      salaryUsd: 3350,
      hours: 'Long-haul routes · two weeks out',
      type: 'Full-time',
      tags: ['LMIA sponsorship', 'Licence conversion support'],
      desc: 'Cross-province freight for a logistics company. AZ licence conversion, medical and training are arranged by the employer on arrival.',
      posted: '1 week ago'
    }
  ];

  /* Every country we recruit into, in the order the homepage lists them.
     The job data above is the single source of truth for the counts, so a
     country with no open role still appears here and simply shows zero. */
  var COUNTRIES = [
    { name: 'Germany',        region: 'Europe' },
    { name: 'Netherlands',    region: 'Europe' },
    { name: 'Belgium',        region: 'Europe' },
    { name: 'United Kingdom', region: 'Europe' },
    { name: 'Poland',         region: 'Europe' },
    { name: 'Austria',        region: 'Europe' },
    { name: 'Sweden',         region: 'Europe' },
    { name: 'Norway',         region: 'Europe' },
    { name: 'Finland',        region: 'Europe' },
    { name: 'Italy',          region: 'Europe' },
    { name: 'Spain',          region: 'Europe' },
    { name: 'Portugal',       region: 'Europe' },
    { name: 'Greece',         region: 'Europe' },
    { name: 'USA',            region: 'North America' },
    { name: 'Canada',         region: 'North America' }
  ];

  var REGIONS = ['Europe', 'North America'];

  /* Flag per country, looked up at render time rather than stored on the
     record, so a country arriving from the bot still gets its flag. */
  var FLAGS = {
    'Germany': '🇩🇪', 'Netherlands': '🇳🇱', 'Belgium': '🇧🇪', 'United Kingdom': '🇬🇧',
    'Poland': '🇵🇱', 'Austria': '🇦🇹', 'Sweden': '🇸🇪', 'Norway': '🇳🇴',
    'Finland': '🇫🇮', 'Italy': '🇮🇹', 'Spain': '🇪🇸', 'Portugal': '🇵🇹',
    'Greece': '🇬🇷', 'USA': '🇺🇸', 'Canada': '🇨🇦', 'Ireland': '🇮🇪',
    'Denmark': '🇩🇰', 'France': '🇫🇷', 'Czechia': '🇨🇿', 'Romania': '🇷🇴',
    'Hungary': '🇭🇺', 'Croatia': '🇭🇷', 'Slovakia': '🇸🇰', 'Lithuania': '🇱🇹',
    'Latvia': '🇱🇻', 'Estonia': '🇪🇪', 'Switzerland': '🇨🇭', 'Malta': '🇲🇹'
  };

  function flagFor(name) { return FLAGS[name] || '🌍'; }

  /* ------------------------------------------------------------------------
     2b. Live vacancies

     JOBS above is the fallback. On load we ask the bot for the published set
     and swap it in. Everything downstream reads JOBS, so nothing else needs
     to know where the data came from.
     ------------------------------------------------------------------------ */
  var JOBS_SOURCE = 'samples';

  function loadJobs(done) {
    if (!window.fetch || !JOBS_API) { done(); return; }

    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      done();
    }

    /* Never let a hanging request hold the page hostage. */
    var giveUp = window.setTimeout(finish, 4000);

    fetch(JOBS_API, { headers: { 'Accept': 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (list) {
        if (Array.isArray(list) && list.length) {
          JOBS = list;
          JOBS_SOURCE = 'live';
          rebuildCountries();
        }
      })
      .catch(function () { /* offline or opened from disk — keep the samples */ })
      .then(function () {
        window.clearTimeout(giveUp);
        finish();
      });
  }

  /* Any country the admin adds in Telegram should appear on the site without
     a code change, so the country list is derived from the jobs themselves. */
  function rebuildCountries() {
    var seen = {};
    var order = [];

    COUNTRIES.forEach(function (c) { seen[c.name] = c.region; order.push(c.name); });

    JOBS.forEach(function (j) {
      if (!j.country || seen[j.country]) return;
      seen[j.country] = j.region || 'Other';
      order.push(j.country);
    });

    COUNTRIES = order.map(function (name) {
      return { name: name, region: seen[name] };
    });

    /* Show a region only once it actually has a country in it. */
    var regionOrder = ['Europe', 'North America', 'Other'];
    var present = {};
    COUNTRIES.forEach(function (c) { present[c.region] = true; });
    REGIONS = regionOrder.filter(function (r) { return present[r]; });
    Object.keys(present).forEach(function (r) {
      if (regionOrder.indexOf(r) === -1) REGIONS.push(r);
    });
  }

  /* Visa records used by the demo lookup. */
  var VISA_RECORDS = {
    'ARY-2481': {
      code: 'review',
      status: 'Under Review',
      route: 'Germany — National Work Visa (Type D)',
      submitted: '2026-07-14',
      updated: '2026-08-04',
      step: 2,
      note: 'Your file is complete and is with the consulate for assessment. No action is needed from you right now. Reviews at this stage usually take two to four weeks.'
    },
    'ARY-7390': {
      code: 'approved',
      status: 'Approved',
      route: 'Poland — Work Permit Type A',
      submitted: '2026-06-02',
      updated: '2026-08-06',
      step: 3,
      note: 'The employer permit has been approved. Your case officer will contact you to book the visa appointment and confirm the travel window.'
    },
    'ARY-5162': {
      code: 'action',
      status: 'Need More Documents',
      route: 'Sweden — Work Permit',
      submitted: '2026-07-21',
      updated: '2026-08-07',
      step: 2,
      note: 'Your application is on hold until the documents below reach our office. Send clear photos or scans by WhatsApp, or bring the originals to the Erbil office.',
      docs: [
        'Passport copy valid for at least 12 more months',
        'Signed employment contract — page 3 is missing',
        'Medical certificate issued within the last 3 months'
      ]
    },
    'ARY-6034': {
      code: 'issued',
      status: 'Issued',
      route: 'Netherlands — Highly Skilled / GVVA Permit',
      submitted: '2026-05-19',
      updated: '2026-08-01',
      step: 4,
      note: 'Your visa has been issued and sent to the email on your file. Keep a printed copy with you when you travel. Contact us if the details on the visa do not match your passport.'
    }
  };

  var VISA_STEPS = ['Application received', 'Under review', 'Decision', 'Visa issued'];

  /* ------------------------------------------------------------------------
     3. Header & navigation
     ------------------------------------------------------------------------ */
  /* ------------------------------------------------------------------------
     4b. Back control

     Real history is preferred over the hard-coded href, so "back" returns the
     visitor to where they actually were — a filtered job list, say, rather
     than the generic parent page. The href in the markup is the fallback for a
     cold entry (shared link, new tab, search result) and for no-JS, so the
     control is never a dead end.
     ------------------------------------------------------------------------ */
  function initBack() {
    var btn = $('[data-back]');
    if (!btn) return;

    /* A same-origin referrer is the reliable signal that the previous entry in
       history belongs to this site. history.length counts the browser's whole
       session and would send people to another site. */
    var cameFromSite = false;
    try {
      cameFromSite = !!document.referrer &&
        new URL(document.referrer).origin === window.location.origin;
    } catch (e) {
      cameFromSite = false;
    }

    if (!cameFromSite) {
      /* The home page has no parent to offer, so it drops the control rather
         than linking to itself. Inner pages keep the href fallback. */
      if (btn.hasAttribute('data-back-optional') && btn.parentNode) {
        btn.parentNode.removeChild(btn);
      }
      return;
    }

    btn.hidden = false;
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      window.history.back();
    });
  }

  function initHeader() {
    var header = $('[data-header]');
    var toggle = $('[data-nav-toggle]');
    var panel  = $('[data-mobile-nav]');
    if (!header) return;

    /* Shadow once the page is scrolled */
    var onScroll = function () {
      header.classList.toggle('is-stuck', window.scrollY > 8);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    /* Mobile panel — opens with a CSS slide, closes with the mirror animation
       before the element is actually hidden. */
    var closing = null;

    function closeNav() {
      if (!toggle || !panel || panel.hidden) return;
      toggle.setAttribute('aria-expanded', 'false');

      if (!motionOK()) { panel.hidden = true; return; }

      panel.classList.add('is-closing');
      window.clearTimeout(closing);
      closing = window.setTimeout(function () {
        panel.classList.remove('is-closing');
        panel.hidden = true;
      }, 210);
    }

    function openNav() {
      if (!toggle || !panel) return;
      window.clearTimeout(closing);
      panel.classList.remove('is-closing');
      toggle.setAttribute('aria-expanded', 'true');
      panel.hidden = false;
    }

    if (toggle && panel) {
      toggle.addEventListener('click', function () {
        var open = toggle.getAttribute('aria-expanded') === 'true';
        if (open) closeNav(); else openNav();
      });

      $$('a', panel).forEach(function (link) {
        link.addEventListener('click', closeNav);
      });

      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
          closeNav();
          toggle.focus();
        }
      });

      document.addEventListener('click', function (e) {
        if (panel.hidden) return;
        if (!panel.contains(e.target) && !toggle.contains(e.target)) closeNav();
      });

      window.matchMedia('(min-width: 768px)').addEventListener('change', closeNav);
    }

    /* The current page is marked with aria-current="page" in each HTML file,
       so navigation highlighting works even before this script runs. */
  }

  /* ------------------------------------------------------------------------
     4. Hero background video

     Plays muted and looped. Autoplay is skipped when the visitor asks for
     reduced motion, or when the browser reports a metered or slow connection —
     the poster frame shows instead and the button starts it by hand.
     ------------------------------------------------------------------------ */
  function initHero() {
    var video  = $('[data-hero-video]');
    var toggle = $('[data-hero-toggle]');
    if (!video) return;

    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    var saveData = !!(conn && (conn.saveData || /^(2g|slow-2g|3g)$/.test(conn.effectiveType || '')));
    var allowAutoplay = !reduceMotion.matches && !saveData;

    function setState(playing) {
      if (!toggle) return;
      toggle.setAttribute('data-state', playing ? 'playing' : 'paused');
      toggle.setAttribute('aria-label', playing ? 'Pause background video' : 'Play background video');
    }

    function play() {
      var p = video.play();
      /* Autoplay is refused in some contexts — fall back to the poster frame. */
      if (p && typeof p.catch === 'function') p.catch(function () { setState(false); });
    }

    if (allowAutoplay) {
      video.preload = 'auto';
      play();
    } else {
      setState(false);
    }

    if (toggle) {
      toggle.addEventListener('click', function () {
        if (video.paused) play(); else video.pause();
      });
    }

    video.addEventListener('play',  function () { setState(true); });
    video.addEventListener('pause', function () { setState(false); });

    /* Don't decode video the visitor cannot see. */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) video.pause();
      else if (allowAutoplay) play();
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!allowAutoplay) return;
          if (entry.isIntersecting) play(); else video.pause();
        });
      }, { threshold: 0.15 }).observe(video);
    }
  }

  /* ------------------------------------------------------------------------
     5. Jobs
     ------------------------------------------------------------------------ */
  var savedJobs = store.get('aryos.savedJobs', []);

  function jobCard(job, index) {
    var isSaved = savedJobs.indexOf(job.id) !== -1;
    var stagger = 'style="--stagger:' + (Math.min(index || 0, 8) * 70) + 'ms"';

    var tags = (job.tags || []).map(function (t) {
      return '<li class="tag tag--muted">' + escapeHtml(t) + '</li>';
    }).join('');

    /* A photo uploaded through the bot replaces the placeholder. onerror
       falls back to the placeholder if the file went missing on the server. */
    var flag = '<span class="job__flag">' +
                 '<span aria-hidden="true">' + flagFor(job.country) + '</span> ' +
                 escapeHtml(job.country) +
               '</span>';
    var media = job.photo
      ? '<div class="job__media job__media--photo">' +
          '<img src="' + escapeHtml(job.photo) + '" alt="" loading="lazy" decoding="async" ' +
               'onerror="this.closest(\'.job__media\').classList.add(\'is-broken\')">' +
          flag +
        '</div>'
      : '<div class="job__media ph ph--job">' +
          '<span class="ph__label">Job image placeholder</span>' + flag +
        '</div>';

    return '' +
      '<article class="job is-entering" id="job-' + job.id + '" ' + stagger + '>' +
        media +
        '<div class="job__body">' +
          '<h3 class="job__title">' + escapeHtml(job.title) + '</h3>' +
          '<p class="job__location">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 10-14 0c0 4.9 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/></svg>' +
            escapeHtml(job.city) + ', ' + escapeHtml(job.country) +
          '</p>' +
          '<dl class="job__facts">' +
            '<div><dt>Salary</dt><dd class="job__salary">' + escapeHtml(job.salary) + '</dd></div>' +
            '<div><dt>Working hours</dt><dd>' + escapeHtml(job.hours) + '</dd></div>' +
          '</dl>' +
          '<ul class="job__tags">' +
            '<li class="tag">' + escapeHtml(job.type) + '</li>' +
            '<li class="tag">' + escapeHtml(job.category) + '</li>' +
            tags +
          '</ul>' +
          '<p class="job__desc">' + escapeHtml(job.desc) + '</p>' +
          '<div class="job__actions">' +
            '<button type="button" class="btn btn--primary" data-apply-job-id="' + job.id + '">Apply Now</button>' +
            '<button type="button" class="icon-btn" data-save="' + job.id + '"' +
              ' aria-pressed="' + isSaved + '"' +
              ' aria-label="Save ' + escapeHtml(job.title) + ' job">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10a1 1 0 011 1v15l-6-4-6 4V5a1 1 0 011-1z"/></svg>' +
            '</button>' +
          '</div>' +
          '<p class="job__ref">Ref ' + escapeHtml(job.id) + ' · Posted ' + escapeHtml(job.posted) + '</p>' +
        '</div>' +
      '</article>';
  }

  /* Save + Apply work the same on the jobs page and in the homepage shortlist. */
  function wireJobActions(container) {
    container.addEventListener('click', function (e) {
      var saveBtn = e.target.closest('[data-save]');
      if (saveBtn) {
        var id = saveBtn.getAttribute('data-save');
        var i = savedJobs.indexOf(id);
        var nowSaved = i === -1;
        if (nowSaved) savedJobs.push(id); else savedJobs.splice(i, 1);

        /* Mirror the change on every copy of the card that is on screen. */
        $$('[data-save="' + id + '"]').forEach(function (btn) {
          btn.setAttribute('aria-pressed', String(nowSaved));
        });
        store.set('aryos.savedJobs', savedJobs);

        var job = JOBS.filter(function (j) { return j.id === id; })[0];
        var label = job ? job.title : 'Job';
        toast(nowSaved ? label + ' saved' : label + ' removed from saved',
              nowSaved ? 'ok' : null);
        return;
      }

      var applyBtn = e.target.closest('[data-apply-job-id]');
      if (applyBtn) applyJob(applyBtn.getAttribute('data-apply-job-id'));
    });
  }

  /* Homepage: the three most recent roles, no filters. */
  function initFeaturedJobs() {
    var box = $('[data-featured-jobs]');
    if (!box) return;
    box.innerHTML = JOBS.slice(0, 3).map(jobCard).join('');
    wireJobActions(box);
  }

  /* Homepage: rebuild the region blocks straight from the job data, so adding
     a country to COUNTRIES (or a job to JOBS) is the only edit ever needed. */
  function initRegions() {
    var box = $('[data-regions]');
    if (!box) return;

    var html = REGIONS.map(function (region) {
      var inRegion = COUNTRIES.filter(function (c) { return c.region === region; });
      if (!inRegion.length) return '';

      var total = JOBS.filter(function (j) { return j.region === region; }).length;

      var cards = inRegion.map(function (c) {
        return '<li data-reveal="zoom">' +
                 '<a class="country" href="jobs.html?country=' + encodeURIComponent(c.name) + '">' +
                   '<span class="country__row">' +
                     '<span class="country__flag" aria-hidden="true">' + flagFor(c.name) + '</span>' +
                     '<span class="country__name">' + escapeHtml(c.name) + '</span>' +
                   '</span>' +
                   '<span class="country__meta" data-count="' + escapeHtml(c.name) + '">—</span>' +
                 '</a>' +
               '</li>';
      }).join('');

      return '' +
        '<section class="region" data-reveal="up">' +
          '<div class="region__head">' +
            '<h3 class="region__title">' + escapeHtml(region) + '</h3>' +
            '<span class="region__count">' + inRegion.length + ' countries · ' +
              total + (total === 1 ? ' role' : ' roles') + '</span>' +
          '</div>' +
          '<ul class="countries" data-reveal-group="60">' + cards + '</ul>' +
        '</section>';
    }).join('');

    box.innerHTML = html;
  }

  /* Homepage country cards show counts taken from the job data itself.
     The number counts up the first time the card scrolls into view. */
  function initCountryCounts() {
    var cells = $$('[data-count]');
    if (!cells.length) return;

    function fill(el) {
      var name = el.getAttribute('data-count');
      var n = JOBS.filter(function (j) { return j.country === name; }).length;
      el.classList.add('is-counting');
      countUp(el, n, function (v) {
        if (n === 0) return 'Register interest';
        return v === 1 ? '1 open role' : v + ' open roles';
      });
    }

    if (!('IntersectionObserver' in window) || !motionOK()) {
      cells.forEach(fill);
      return;
    }

    var obs = new IntersectionObserver(function (entries, o) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        fill(entry.target);
        o.unobserve(entry.target);
      });
    }, { threshold: 0.4 });

    cells.forEach(function (el) { obs.observe(el); });
  }

  function initJobs() {
    var list    = $('[data-jobs]');
    var empty   = $('[data-jobs-empty]');
    var form    = $('[data-filters]');
    var counter = $('[data-results-count]');
    if (!list || !form) return;

    var search   = $('#f-search');
    var country  = $('#f-country');
    var category = $('#f-category');
    var salary   = $('#f-salary');

    /* Rebuild the country and category menus from the jobs actually on offer,
       so a country or category added in Telegram shows up here by itself and
       no option ever points at an empty result. */
    function syncFilters() {
      var keepCountry = country.value;
      var keepCategory = category.value;

      var used = {};
      JOBS.forEach(function (j) { used[j.country] = true; });

      var groups = REGIONS.map(function (region) {
        var names = COUNTRIES
          .filter(function (c) { return c.region === region && used[c.name]; })
          .map(function (c) { return c.name; })
          .sort();
        if (!names.length) return '';
        return '<optgroup label="' + escapeHtml(region) + '">' +
          names.map(function (n) {
            return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>';
          }).join('') + '</optgroup>';
      }).join('');

      country.innerHTML = '<option value="">All countries</option>' + groups;
      if (keepCountry) country.value = keepCountry;

      var cats = [];
      JOBS.forEach(function (j) {
        if (j.category && cats.indexOf(j.category) === -1) cats.push(j.category);
      });
      cats.sort();

      category.innerHTML = '<option value="">All categories</option>' +
        cats.map(function (c) {
          return '<option value="' + escapeHtml(c) + '">' + escapeHtml(c) + '</option>';
        }).join('');
      if (keepCategory) category.value = keepCategory;
    }

    function matches(job) {
      var q = search.value.trim().toLowerCase();
      if (q) {
        var haystack = [job.title, job.city, job.country, job.category, job.desc].join(' ').toLowerCase();
        if (haystack.indexOf(q) === -1) return false;
      }
      if (country.value && job.country !== country.value) return false;
      if (category.value && job.category !== category.value) return false;
      if (Number(salary.value) && job.salaryUsd < Number(salary.value)) return false;
      return true;
    }

    /* Placeholder cards shown for a beat while the list is re-filtered, so the
       grid never flashes empty. */
    function skeletonMarkup(n) {
      var one =
        '<div class="job-skeleton" aria-hidden="true">' +
          '<div class="skeleton job-skeleton__media"></div>' +
          '<div class="skeleton job-skeleton__line job-skeleton__line--lg"></div>' +
          '<div class="skeleton job-skeleton__line job-skeleton__line--sm"></div>' +
          '<div class="skeleton job-skeleton__block"></div>' +
          '<div class="skeleton job-skeleton__line"></div>' +
        '</div>';
      return new Array(n + 1).join(one);
    }

    function paint(results) {
      list.innerHTML = results.map(jobCard).join('');
      list.hidden = results.length === 0;
      list.classList.remove('is-swapping');
      if (empty) empty.hidden = results.length !== 0;

      if (counter) {
        counter.textContent = results.length === JOBS.length
          ? 'Showing all ' + JOBS.length + ' jobs'
          : 'Showing ' + results.length + ' of ' + JOBS.length + ' jobs';
        counter.classList.remove('is-updating');
        /* Force a reflow so the pop animation restarts on every change. */
        void counter.offsetWidth;
        counter.classList.add('is-updating');
      }
    }

    var swapTimer = null;

    function render(animate) {
      var results = JOBS.filter(matches);

      if (!animate || !motionOK()) { paint(results); return; }

      list.classList.add('is-swapping');
      window.clearTimeout(swapTimer);
      swapTimer = window.setTimeout(function () { paint(results); }, 170);
    }

    /* First paint: show skeletons briefly so the page feels alive on arrival. */
    function firstRender() {
      if (!motionOK()) { render(false); return; }
      list.innerHTML = skeletonMarkup(Math.min(JOBS.length, 4));
      window.setTimeout(function () { render(false); }, 380);
    }

    ['input', 'change'].forEach(function (evt) {
      form.addEventListener(evt, function () { render(true); });
    });
    form.addEventListener('submit', function (e) { e.preventDefault(); render(true); });

    $$('[data-clear-filters]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        form.reset();
        render(true);
        search.focus();
        toast('Filters cleared');
      });
    });

    wireJobActions(list);
    syncFilters();

    /* Arriving from a homepage country card: jobs.html?country=Germany */
    var params = new URLSearchParams(window.location.search);
    var preCountry = params.get('country');
    var preSearch  = params.get('q');
    if (preCountry) country.value = preCountry;
    if (preSearch) search.value = preSearch;

    firstRender();

    if (preCountry) {
      window.setTimeout(function () {
        toast('Filtered to ' + preCountry);
      }, 500);
    }
  }

  /* ------------------------------------------------------------------------
     5b. Apply wizard

     "Apply Now" opens a full-screen, one-question-at-a-time application. The
     answers and three photos are posted to the bot, which notifies the admin
     in Telegram. If the endpoint is unreachable the candidate is handed to
     the contact page instead, so an application is never simply lost.
     ------------------------------------------------------------------------ */
  var APPLY_API = '/apply';

  var APPLY_STEPS = [
    /* Nothing is collected until this is accepted. It is a real step so it
       gets its own screen, its own history entry and its own Back button. */
    { id: 'consent', type: 'consent', label: 'Before you start' },

    { id: 'fullName', type: 'text', label: 'What is your full name?',
      help: 'Exactly as it appears on your passport or national ID.',
      placeholder: 'First and family name', autocomplete: 'name',
      validate: function (v) { return v.trim().length >= 3 || 'Please enter your full name.'; } },

    { id: 'phone', type: 'tel', label: 'What is your phone number?',
      help: 'We reply on WhatsApp where possible. Include the country code.',
      placeholder: '+964 ...', autocomplete: 'tel',
      validate: function (v) { return v.replace(/\D/g, '').length >= 7 || 'Please enter a phone number we can reach you on.'; } },

    { id: 'age', type: 'number', label: 'How old are you?',
      placeholder: 'Age in years', min: 16, max: 70,
      validate: function (v) {
        var n = Number(v);
        return (v !== '' && n >= 16 && n <= 70) || 'Enter an age between 16 and 70.';
      } },

    { id: 'gender', type: 'choice', label: 'Gender',
      options: ['Male', 'Female', 'Prefer not to say'] },

    { id: 'nationality', type: 'choice', label: 'What is your nationality?',
      options: ['Iraq', 'Iraq — Kurdistan Region', 'Syria', 'Iran', 'Turkey', 'Jordan'],
      other: 'Another nationality' },

    { id: 'maritalStatus', type: 'choice', label: 'Are you married or single?',
      options: ['Single', 'Married', 'Divorced', 'Widowed'] },

    { id: 'familyMembers', type: 'number', label: 'How many people are in your family?',
      help: 'Including yourself. This helps us advise on housing and family visas.',
      placeholder: 'Number of family members', min: 1, max: 30,
      validate: function (v) {
        var n = Number(v);
        return (v !== '' && n >= 1 && n <= 30) || 'Enter a number between 1 and 30.';
      } },

    { id: 'education', type: 'choice', label: 'What is your highest level of education?',
      options: ['No formal schooling', 'Primary school', 'Secondary / high school',
                'Vocational / diploma', "Bachelor's degree", "Master's degree or higher"] },

    { id: 'currentJob', type: 'text', label: 'What is your current job?',
      help: 'Write "Not working" if you are between jobs.',
      placeholder: 'e.g. Electrician at a construction company',
      validate: function (v) { return v.trim().length >= 2 || 'Tell us your current job, or write "Not working".'; } },

    { id: 'experience', type: 'textarea', label: 'What work experience do you have?',
      help: 'Trade, how many years, which employers and which countries.',
      placeholder: 'e.g. 6 years as an electrician in Erbil, 2 years in Turkey…',
      validate: function (v) { return v.trim().length >= 15 || 'Please give us a little more detail — a sentence or two is enough.'; } },

    { id: 'skills', type: 'textarea', label: 'What skills do you have?',
      help: 'Licences, certificates, machines you can operate, software you know.',
      placeholder: 'e.g. Driving licence, forklift certificate, welding MIG/MAG…',
      validate: function (v) { return v.trim().length >= 3 || 'List at least one skill.'; } },

    { id: 'languages', type: 'tags', label: 'Which languages do you speak?',
      help: 'Tap all that apply. You can add another if it is not listed.',
      options: ['Kurdish', 'Arabic', 'English', 'Turkish', 'Persian', 'German', 'Russian'],
      other: 'Another language',
      validate: function (v) { return (v && v.length) ? true : 'Select at least one language.'; } },

    { id: 'criminalRecord', type: 'choice', label: 'Have you ever been arrested or convicted of a crime?',
      help: 'Answer honestly. Consulates check this, and a declared old case is far less of a problem than one they discover.',
      options: ['No', 'Yes'] },

    { id: 'criminalDetails', type: 'textarea', label: 'Please give the details',
      help: 'Year, country, the charge, and whether the case is closed.',
      placeholder: 'e.g. 2016, Iraq, traffic offence, case closed and fine paid',
      onlyIf: function (d) { return d.criminalRecord === 'Yes'; },
      validate: function (v) { return v.trim().length >= 10 || 'Please describe the case briefly.'; } },

    { id: 'selfie', type: 'photo', label: 'Now take a selfie',
      help: 'Stand in a bright place, face the camera and keep your whole face visible.',
      guide: true, capture: 'user' },

    { id: 'idFront', type: 'photo', label: 'Photo of your national ID — front',
      help: 'Lay it flat, fill the frame, and make sure every number is readable.' },

    { id: 'idBack', type: 'photo', label: 'Photo of your national ID — back',
      help: 'Same again for the reverse side.' }
  ];

  var applyState = null;

  function applyVisibleSteps() {
    return APPLY_STEPS.filter(function (s) {
      return !s.onlyIf || s.onlyIf(applyState.data);
    });
  }

  /* --- Opening and closing ------------------------------------------------ */
  function openApply(jobId) {
    var root = $('[data-apply]');
    if (!root) { window.location.href = 'contact.html?job=' + encodeURIComponent(jobId); return; }

    var job = JOBS.filter(function (j) { return j.id === jobId; })[0];

    applyState = {
      i: 0,
      data: {},
      jobId: jobId,
      job: job,
      sending: false,
      done: false,
      lastFocus: document.activeElement
    };

    var label = $('[data-apply-job]');
    if (label) {
      label.innerHTML = job
        ? 'Applying for <strong>' + escapeHtml(job.title) + '</strong> — ' +
          escapeHtml(job.city) + ', ' + escapeHtml(job.country)
        : 'Open application';
    }

    root.hidden = false;
    document.body.classList.add('is-locked');

    /* Each screen becomes its own history entry, so the phone's Back button
       returns to the previous question instead of leaving the site. */
    applyState.baseUrl = window.location.pathname + window.location.search;
    pushApplyHistory(true);

    renderApplyStep();
  }

  /* history: replace for the first screen, push for the rest. Guarded so the
     popstate handler can move between steps without pushing again. */
  var applyPopping = false;

  function pushApplyHistory(replace) {
    if (!applyState || !window.history || !window.history.pushState) return;

    var step = applyVisibleSteps()[applyState.i];
    var slug = step ? step.id : 'review';
    var url = applyState.baseUrl + '#apply/' + slug;
    var state = { aryosApply: true, step: applyState.i };

    try {
      if (replace) window.history.replaceState(state, '', url);
      else window.history.pushState(state, '', url);
    } catch (e) { /* file:// blocks pushState — the wizard still works */ }
  }

  function onApplyPop(e) {
    var root = $('[data-apply]');
    if (!root || root.hidden || !applyState) return;

    var st = e.state;

    /* Navigated away from the wizard entirely — close it. */
    if (!st || !st.aryosApply) {
      applyPopping = true;
      closeApply(true);
      applyPopping = false;
      return;
    }

    /* Otherwise land on whichever step that entry represents. */
    var target = Math.max(0, Math.min(st.step, applyVisibleSteps().length));
    if (target === applyState.i) return;

    applyPopping = true;
    var back = target < applyState.i;
    applyState.i = target;
    renderApplyStep(back ? 'back' : 'fwd');
    applyPopping = false;
  }

  function closeApply(force) {
    var root = $('[data-apply]');
    if (!root || root.hidden) return;

    var answered = applyState && Object.keys(applyState.data).length > 0;
    if (!force && answered && !applyState.done &&
        !window.confirm('Close the application? Your answers will be lost.')) {
      return;
    }

    root.hidden = true;
    document.body.classList.remove('is-locked');

    /* Drop the wizard's history entries so Back does not reopen it. */
    if (!applyPopping && window.history && window.history.state &&
        window.history.state.aryosApply) {
      try {
        window.history.replaceState({}, '', applyState.baseUrl || window.location.pathname);
      } catch (e) { /* ignore */ }
    }

    if (applyState && applyState.lastFocus && applyState.lastFocus.focus) {
      applyState.lastFocus.focus();
    }
    applyState = null;
  }

  /* --- Rendering ---------------------------------------------------------- */
  function renderApplyStep(direction) {
    var body = $('[data-apply-body]');
    var steps = applyVisibleSteps();
    var step = steps[applyState.i];

    /* Record the new screen unless we got here by the Back button itself. */
    if (!applyPopping && direction) pushApplyHistory(false);

    updateApplyChrome(steps);

    if (!step) { renderApplyReview(); return; }

    var value = applyState.data[step.id];
    var html = '<div class="astep" data-astep>' +
      '<h3 class="astep__q">' + escapeHtml(step.label) + '</h3>' +
      (step.help ? '<p class="astep__help">' + escapeHtml(step.help) + '</p>' : '');

    if (step.type === 'text' || step.type === 'tel' || step.type === 'number') {
      html += '<input class="astep__input" type="' +
        (step.type === 'number' ? 'number' : step.type === 'tel' ? 'tel' : 'text') + '" ' +
        (step.type === 'number' ? 'inputmode="numeric" min="' + step.min + '" max="' + step.max + '" ' : '') +
        (step.autocomplete ? 'autocomplete="' + step.autocomplete + '" ' : 'autocomplete="off" ') +
        'placeholder="' + escapeHtml(step.placeholder || '') + '" ' +
        'value="' + escapeHtml(value == null ? '' : value) + '" data-afield>';

    } else if (step.type === 'textarea') {
      html += '<textarea class="astep__input astep__input--area" rows="5" ' +
        'placeholder="' + escapeHtml(step.placeholder || '') + '" data-afield>' +
        escapeHtml(value == null ? '' : value) + '</textarea>';

    } else if (step.type === 'choice') {
      html += '<div class="achoices" role="radiogroup" aria-label="' + escapeHtml(step.label) + '">';
      step.options.forEach(function (o) {
        html += '<button type="button" class="achoice' + (value === o ? ' is-on' : '') +
          '" role="radio" aria-checked="' + (value === o) + '" data-achoice="' + escapeHtml(o) + '">' +
          '<span class="achoice__dot" aria-hidden="true"></span>' + escapeHtml(o) + '</button>';
      });
      if (step.other) {
        var isOther = value != null && step.options.indexOf(value) === -1 && value !== '';
        html += '<button type="button" class="achoice' + (isOther ? ' is-on' : '') +
          '" role="radio" aria-checked="' + isOther + '" data-aother>' +
          '<span class="achoice__dot" aria-hidden="true"></span>' + escapeHtml(step.other) + '</button>';
        html += '<input class="astep__input astep__input--other" type="text" ' +
          'placeholder="Type it here" value="' + (isOther ? escapeHtml(value) : '') + '" ' +
          'data-aotherfield' + (isOther ? '' : ' hidden') + '>';
      }
      html += '</div>';

    } else if (step.type === 'tags') {
      var picked = value || [];
      html += '<div class="achoices achoices--wrap">';
      step.options.forEach(function (o) {
        var on = picked.indexOf(o) !== -1;
        html += '<button type="button" class="atag' + (on ? ' is-on' : '') +
          '" aria-pressed="' + on + '" data-atag="' + escapeHtml(o) + '">' + escapeHtml(o) + '</button>';
      });
      html += '</div>' +
        '<input class="astep__input astep__input--other" type="text" ' +
        'placeholder="' + escapeHtml(step.other || 'Add another') + '" data-aextra>' +
        '<p class="astep__note" data-acount></p>';

    } else if (step.type === 'photo') {
      html += applyPhotoMarkup(step, value);

    } else if (step.type === 'consent') {
      html += applyConsentMarkup(value === true);
    }

    html += '<p class="astep__error" data-aerror hidden></p></div>';

    body.innerHTML = html;
    body.scrollTop = 0;

    var panel = $('[data-apply-panel]');
    if (panel && motionOK()) {
      panel.classList.remove('is-fwd', 'is-back');
      void panel.offsetWidth;
      panel.classList.add(direction === 'back' ? 'is-back' : 'is-fwd');
    }

    wireApplyStep(step);
  }

  /* The gate every applicant passes through first. The points below are a
     plain-language summary; terms.html carries the full text. */
  var CONSENT_POINTS = [
    ['What we collect',
     'Your answers, a selfie and photographs of both sides of your national ID. ' +
     'We need the ID to prepare a work permit and visa application in your name.'],
    ['Who sees it',
     'Aryos Group staff, the employer offering the job, and the consulate or ' +
     'immigration authority handling your permit. Nobody else.'],
    ['We never ask for money to apply',
     'Applying is free. No Aryos Group employee will ever ask you for a payment ' +
     'to be shortlisted. Report anyone who does.'],
    ['Your answers must be true',
     'Consulates verify what you tell them. A false answer — especially about a ' +
     'past arrest — can get your application refused and you banned from ' +
     'reapplying for years.'],
    ['You stay in control',
     'You can ask us to correct or delete your file at any time. Files with no ' +
     'activity are deleted after 24 months.']
  ];

  function applyConsentMarkup(agreed) {
    var points = CONSENT_POINTS.map(function (p) {
      return '<li class="aterms__point">' +
        '<strong>' + escapeHtml(p[0]) + '</strong>' +
        '<span>' + escapeHtml(p[1]) + '</span></li>';
    }).join('');

    return '' +
      '<ul class="aterms">' + points + '</ul>' +
      '<p class="aterms__link">' +
        'Read the <a href="terms.html" target="_blank" rel="noopener">full terms of use ' +
        'and privacy notice</a> (opens in a new tab).' +
      '</p>' +
      '<label class="aagree' + (agreed ? ' is-on' : '') + '" data-aagree-box>' +
        '<input type="checkbox" data-aagree' + (agreed ? ' checked' : '') + '>' +
        '<span class="aagree__box" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24"><path d="M5 13l4 4 10-11"/></svg>' +
        '</span>' +
        '<span class="aagree__text">I have read and agree to the terms of use and ' +
          'privacy notice, and I confirm that the information I am about to give ' +
          'is true.</span>' +
      '</label>';
  }

  function applyPhotoMarkup(step, value) {
    var html = '';

    /* The two guide images carry their own headings and captions, so no
       labels are added around them — that would only repeat the artwork. */
    if (step.guide) {
      html +=
        '<div class="aguide">' +
          '<picture class="aguide__item">' +
            '<source type="image/webp" srcset="media/guide/kyc-good-480.webp 480w, media/guide/kyc-good.webp 719w" ' +
                    'sizes="(min-width: 560px) 47vw, 100vw">' +
            '<img src="media/guide/kyc-good.jpg" ' +
                 'srcset="media/guide/kyc-good-480.jpg 480w, media/guide/kyc-good.jpg 719w" ' +
                 'sizes="(min-width: 560px) 47vw, 100vw" ' +
                 'width="719" height="1086" loading="lazy" decoding="async" ' +
                 'alt="Good KYC photo, accepted: well lit, face clearly visible and facing the camera">' +
          '</picture>' +
          '<picture class="aguide__item">' +
            '<source type="image/webp" srcset="media/guide/kyc-bad-480.webp 480w, media/guide/kyc-bad.webp 708w" ' +
                    'sizes="(min-width: 560px) 47vw, 100vw">' +
            '<img src="media/guide/kyc-bad.jpg" ' +
                 'srcset="media/guide/kyc-bad-480.jpg 480w, media/guide/kyc-bad.jpg 708w" ' +
                 'sizes="(min-width: 560px) 47vw, 100vw" ' +
                 'width="708" height="1086" loading="lazy" decoding="async" ' +
                 'alt="Bad KYC photos, rejected: one too dark to see the face, one not facing the camera">' +
          '</picture>' +
        '</div>';
    }

    html +=
      '<div class="ashot' + (value ? ' has-photo' : '') + '" data-ashot>' +
        '<div class="ashot__preview" data-apreview>' +
          (value ? '<img src="' + value + '" alt="Your photo">' : '') +
        '</div>' +
        '<label class="ashot__drop">' +
          '<input type="file" accept="image/*"' +
            (step.capture ? ' capture="' + step.capture + '"' : '') +
            ' data-aphoto hidden>' +
          '<span class="ashot__icon" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-2h6l2 2h3v11H4z"/><circle cx="12" cy="13" r="3.4"/></svg>' +
          '</span>' +
          '<span class="ashot__label">' + (value ? 'Take a different photo' : 'Take or choose a photo') + '</span>' +
          '<small class="ashot__hint">JPG or PNG · up to 12 MB</small>' +
        '</label>' +
      '</div>';

    return html;
  }

  function updateApplyChrome(steps) {
    var total = steps.length + 1;                 /* + the review screen */
    var at = Math.min(applyState.i, steps.length);
    var pct = Math.round((at / total) * 100);

    var onConsent = steps[at] && steps[at].type === 'consent';
    /* The terms screen is not a question, so it is excluded from the count. */
    var questions = steps.filter(function (s) { return s.type !== 'consent'; }).length;
    var qAt = steps.slice(0, at).filter(function (s) { return s.type !== 'consent'; }).length;

    var bar = $('[data-apply-bar]');
    var track = $('[data-apply-progress]');
    var count = $('[data-apply-count]');
    var back = $('[data-apply-back]');
    var next = $('[data-apply-next]');

    if (bar) bar.style.transform = 'scaleX(' + (at / total) + ')';
    if (track) track.setAttribute('aria-valuenow', String(pct));
    if (count) {
      count.textContent =
        applyState.done ? '' :
        onConsent       ? 'Terms of use' :
        at >= steps.length ? 'Last step — check your answers'
                           : 'Question ' + (qAt + 1) + ' of ' + questions;
    }
    if (back) back.hidden = applyState.i === 0 || applyState.done;
    if (next) {
      next.hidden = !!applyState.done;
      next.textContent =
        onConsent ? 'I agree — continue' :
        at >= steps.length ? 'Send application' : 'Continue';
    }
  }

  function wireApplyStep(step) {
    var body = $('[data-apply-body]');
    var field = $('[data-afield]', body);

    /* Consent: Continue stays disabled until the box is ticked. */
    if (step.type === 'consent') {
      var box = $('[data-aagree]', body);
      var wrap = $('[data-aagree-box]', body);
      var cont = $('[data-apply-next]');

      var sync = function () {
        applyState.data.consent = !!box.checked;
        if (wrap) wrap.classList.toggle('is-on', box.checked);
        if (cont) {
          cont.disabled = !box.checked;
          cont.classList.toggle('is-disabled', !box.checked);
        }
        if (box.checked) clearApplyError();
      };

      box.addEventListener('change', sync);
      sync();
      return;
    }

    /* Every other step re-enables it. */
    var nextBtn = $('[data-apply-next]');
    if (nextBtn) { nextBtn.disabled = false; nextBtn.classList.remove('is-disabled'); }

    if (field) {
      if (!('ontouchstart' in window)) field.focus();
      field.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && step.type !== 'textarea') {
          e.preventDefault();
          applyNext();
        }
      });
      field.addEventListener('input', clearApplyError);
    }

    /* Single-choice */
    $$('[data-achoice]', body).forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyState.data[step.id] = btn.getAttribute('data-achoice');
        clearApplyError();
        var other = $('[data-aotherfield]', body);
        if (other) other.hidden = true;
        $$('[data-achoice],[data-aother]', body).forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-checked', String(on));
        });
        /* A tap is an answer — move on, but leave time to see the selection. */
        window.setTimeout(applyNext, motionOK() ? 220 : 0);
      });
    });

    var otherBtn = $('[data-aother]', body);
    if (otherBtn) {
      otherBtn.addEventListener('click', function () {
        var other = $('[data-aotherfield]', body);
        $$('[data-achoice],[data-aother]', body).forEach(function (b) {
          var on = b === otherBtn;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-checked', String(on));
        });
        if (other) { other.hidden = false; other.focus(); }
        applyState.data[step.id] = other ? other.value.trim() : '';
      });
      var otherField = $('[data-aotherfield]', body);
      if (otherField) {
        otherField.addEventListener('input', function () {
          applyState.data[step.id] = otherField.value.trim();
          clearApplyError();
        });
        otherField.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); applyNext(); }
        });
      }
    }

    /* Multi-select */
    if (step.type === 'tags') {
      if (!applyState.data[step.id]) applyState.data[step.id] = [];
      var picked = applyState.data[step.id];

      var refresh = function () {
        var note = $('[data-acount]', body);
        if (note) {
          note.textContent = picked.length
            ? picked.length + (picked.length === 1 ? ' language selected' : ' languages selected')
            : '';
        }
      };
      refresh();

      $$('[data-atag]', body).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var v = btn.getAttribute('data-atag');
          var at = picked.indexOf(v);
          if (at === -1) picked.push(v); else picked.splice(at, 1);
          btn.classList.toggle('is-on', at === -1);
          btn.setAttribute('aria-pressed', String(at === -1));
          clearApplyError();
          refresh();
        });
      });

      var extra = $('[data-aextra]', body);
      if (extra) {
        extra.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          var v = extra.value.trim();
          if (!v) { applyNext(); return; }
          if (picked.indexOf(v) === -1) picked.push(v);
          extra.value = '';
          renderApplyStep();
        });
      }
    }

    /* Photo capture */
    var input = $('[data-aphoto]', body);
    if (input) {
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) return;
        if (!/^image\//.test(file.type)) {
          showApplyError('That file is not an image. Please choose a photo.');
          return;
        }
        if (file.size > 12 * 1024 * 1024) {
          showApplyError('That photo is larger than 12 MB. Try again with a smaller one.');
          return;
        }

        var shot = $('[data-ashot]', body);
        shot.classList.add('is-working');
        clearApplyError();

        shrinkImage(file, 1400, 0.85, function (dataUrl) {
          shot.classList.remove('is-working');
          if (!dataUrl) {
            showApplyError('That photo could not be read. Please try another one.');
            return;
          }
          applyState.data[step.id] = dataUrl;
          var prev = $('[data-apreview]', body);
          prev.innerHTML = '<img src="' + dataUrl + '" alt="Your photo">';
          shot.classList.add('has-photo');
          var lbl = $('.ashot__label', body);
          if (lbl) lbl.textContent = 'Take a different photo';
          toast('Photo added', 'ok');
        });
      });
    }
  }

  /* Photos from a phone camera are several megabytes. Re-encoding in the
     browser keeps the upload small enough to reach Telegram quickly. */
  function shrinkImage(file, maxSide, quality, done) {
    var reader = new FileReader();
    reader.onerror = function () { done(null); };
    reader.onload = function () {
      var img = new Image();
      img.onerror = function () { done(null); };
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var scale = Math.min(1, maxSide / Math.max(w, h));
        var cw = Math.round(w * scale), ch = Math.round(h * scale);

        try {
          var canvas = document.createElement('canvas');
          canvas.width = cw; canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, cw, ch);
          done(canvas.toDataURL('image/jpeg', quality));
        } catch (e) {
          done(reader.result);          /* canvas blocked — send the original */
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function showApplyError(msg) {
    var el = $('[data-aerror]');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    var step = $('[data-astep]');
    if (step && motionOK()) {
      step.classList.remove('is-invalid');
      void step.offsetWidth;
      step.classList.add('is-invalid');
    }
  }

  function clearApplyError() {
    var el = $('[data-aerror]');
    if (el) { el.hidden = true; el.textContent = ''; }
  }

  /* --- Navigation --------------------------------------------------------- */
  function readApplyField(step) {
    var body = $('[data-apply-body]');
    var field = $('[data-afield]', body);
    if (field) return field.value;
    return applyState.data[step.id];
  }

  function applyNext() {
    if (!applyState || applyState.sending) return;

    var steps = applyVisibleSteps();
    var step = steps[applyState.i];

    if (!step) { submitApplication(); return; }

    var value = readApplyField(step);

    if (step.type === 'consent') {
      if (applyState.data.consent !== true) {
        showApplyError('Please tick the box to agree before you continue.');
        return;
      }
      applyState.consentAt = new Date().toISOString();
      applyState.i += 1;
      renderApplyStep('fwd');
      return;
    }

    if (step.type === 'photo') {
      if (!applyState.data[step.id]) {
        showApplyError('Please add the photo before continuing.');
        return;
      }
    } else if (step.type === 'tags') {
      var extra = $('[data-aextra]');
      if (extra && extra.value.trim()) {
        var v = extra.value.trim();
        if (applyState.data[step.id].indexOf(v) === -1) applyState.data[step.id].push(v);
        extra.value = '';
      }
      value = applyState.data[step.id];
    } else if (step.type === 'choice') {
      value = applyState.data[step.id];
      if (!value) { showApplyError('Please choose an answer.'); return; }
    }

    if (step.validate) {
      var result = step.validate(value == null ? '' : value);
      if (result !== true) { showApplyError(result); return; }
    }

    if (step.type !== 'photo' && step.type !== 'tags' && step.type !== 'choice') {
      applyState.data[step.id] = String(value).trim();
    }

    /* Answering "No" later must not leave stale details behind. */
    if (step.id === 'criminalRecord' && applyState.data.criminalRecord === 'No') {
      delete applyState.data.criminalDetails;
    }

    applyState.i += 1;
    renderApplyStep('fwd');
  }

  /* The on-screen Back button walks the history so the two stay in step. */
  function applyBack() {
    if (!applyState || applyState.i === 0 || applyState.sending) return;

    if (window.history && window.history.state && window.history.state.aryosApply) {
      window.history.back();
      return;
    }
    applyState.i -= 1;
    renderApplyStep('back');
  }

  /* --- Review ------------------------------------------------------------- */
  var APPLY_LABELS = {
    fullName: 'Full name', phone: 'Phone', age: 'Age', gender: 'Gender',
    nationality: 'Nationality', maritalStatus: 'Marital status',
    familyMembers: 'Family members', education: 'Education',
    currentJob: 'Current job', experience: 'Work experience', skills: 'Skills',
    languages: 'Languages', criminalRecord: 'Arrested or convicted',
    criminalDetails: 'Case details'
  };

  function renderApplyReview() {
    var body = $('[data-apply-body]');
    var d = applyState.data;

    var rows = Object.keys(APPLY_LABELS).map(function (k) {
      if (d[k] == null || d[k] === '') return '';
      var v = Array.isArray(d[k]) ? d[k].join(', ') : d[k];
      return '<div class="areview__row"><dt>' + escapeHtml(APPLY_LABELS[k]) + '</dt>' +
             '<dd>' + escapeHtml(v) + '</dd></div>';
    }).join('');

    var shots = [['selfie', 'Selfie'], ['idFront', 'ID front'], ['idBack', 'ID back']]
      .map(function (p) {
        return d[p[0]]
          ? '<figure class="areview__shot"><img src="' + d[p[0]] + '" alt="' + p[1] + '">' +
            '<figcaption>' + p[1] + '</figcaption></figure>'
          : '';
      }).join('');

    body.innerHTML =
      '<div class="astep" data-astep>' +
        '<h3 class="astep__q">Check your application</h3>' +
        '<p class="astep__help">Tap Back to change anything. Once you send it, a case ' +
          'officer reviews your file and replies within 48 hours.</p>' +
        (applyState.job
          ? '<p class="areview__job">Position: <strong>' + escapeHtml(applyState.job.title) +
            '</strong> — ' + escapeHtml(applyState.job.city) + ', ' +
            escapeHtml(applyState.job.country) + ' <span>Ref ' +
            escapeHtml(applyState.job.id) + '</span></p>'
          : '') +
        '<dl class="areview">' + rows + '</dl>' +
        '<div class="areview__shots">' + shots + '</div>' +
        '<p class="astep__note">By sending this you agree that Aryos Group may share these ' +
          'details with the employer and the relevant consulate for this application.</p>' +
        '<p class="astep__error" data-aerror hidden></p>' +
      '</div>';

    body.scrollTop = 0;
  }

  /* --- Submit ------------------------------------------------------------- */
  function submitApplication() {
    var next = $('[data-apply-next]');
    applyState.sending = true;
    setBusy(next, true);

    var payload = {
      jobId: applyState.jobId || '',
      jobTitle: applyState.job ? applyState.job.title : '',
      jobCountry: applyState.job ? applyState.job.country : '',
      jobCity: applyState.job ? applyState.job.city : '',
      submitted: new Date().toISOString(),
      consent: applyState.data.consent === true,
      consentAt: applyState.consentAt || '',
      answers: {}
    };

    Object.keys(applyState.data).forEach(function (k) {
      if (k === 'consent') return;              /* recorded above, not an answer */
      payload.answers[k] = applyState.data[k];
    });

    var settled = false;
    var giveUp = window.setTimeout(function () { finish(false, 'timeout'); }, 45000);

    function finish(ok, why) {
      if (settled) return;
      settled = true;
      window.clearTimeout(giveUp);
      applyState.sending = false;
      setBusy(next, false);
      if (ok) applyDone();
      else applyFailed(why);
    }

    if (!window.fetch) { finish(false, 'unsupported'); return; }

    fetch(APPLY_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        if (res.status === 429) throw new Error('rate');
        if (!res.ok) throw new Error('http');
        return res.json();
      })
      .then(function (r) { finish(!!(r && r.ok), 'server'); })
      .catch(function (e) { finish(false, e.message); });
  }

  function applyDone() {
    applyState.done = true;
    var body = $('[data-apply-body]');
    var ref = applyState.jobId || '';

    body.innerHTML =
      '<div class="adone">' +
        '<span class="adone__tick" aria-hidden="true">' +
          '<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l8 8 15-16"/></svg>' +
        '</span>' +
        '<h3>Application sent</h3>' +
        '<p>Thank you, ' + escapeHtml((applyState.data.fullName || '').split(' ')[0]) + '. ' +
          'Your application has reached our office' + (ref ? ' for <strong>' + escapeHtml(ref) + '</strong>' : '') +
          '. A case officer will review it and contact you on ' +
          escapeHtml(applyState.data.phone || 'the number you gave') + ' within 48 hours.</p>' +
        '<p class="adone__next">Keep your phone available — we usually reply on WhatsApp.</p>' +
        '<div class="adone__actions">' +
          '<a class="btn btn--primary btn--block" href="https://wa.me/9647500000000">Message us on WhatsApp</a>' +
          '<button type="button" class="btn btn--outline btn--block" data-apply-close>Close</button>' +
        '</div>' +
      '</div>';

    updateApplyChrome(applyVisibleSteps());
    var bar = $('[data-apply-bar]');
    if (bar) bar.style.transform = 'scaleX(1)';
    var count = $('[data-apply-count]');
    if (count) count.textContent = '';
    toast('Application sent', 'ok');
  }

  /* The office must still be reachable if the endpoint is down, so the
     candidate is offered WhatsApp and the contact form rather than a dead end. */
  function applyFailed(why) {
    var msg = why === 'rate'
      ? 'Too many applications from this connection. Please wait a few minutes and try again.'
      : 'We could not send your application automatically.';

    showApplyError(msg + ' Nothing is lost — contact us directly and quote the job reference.');

    var body = $('[data-apply-body]');
    if ($('[data-afallback]', body)) return;

    var extra = document.createElement('div');
    extra.className = 'adone__actions';
    extra.setAttribute('data-afallback', '');
    extra.innerHTML =
      '<a class="btn btn--primary btn--block" href="https://wa.me/9647500000000">Send on WhatsApp instead</a>' +
      '<a class="btn btn--outline btn--block" href="contact.html?job=' +
        encodeURIComponent(applyState.jobId || '') + '">Use the contact form</a>';
    body.appendChild(extra);
  }

  /* --- Wiring ------------------------------------------------------------- */
  function initApply() {
    var root = $('[data-apply]');
    if (!root) return;

    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-apply-close]')) { closeApply(applyState && applyState.done); }
    });

    var next = $('[data-apply-next]');
    var back = $('[data-apply-back]');
    if (next) next.addEventListener('click', applyNext);
    if (back) back.addEventListener('click', applyBack);

    document.addEventListener('keydown', function (e) {
      if (root.hidden) return;
      if (e.key === 'Escape') closeApply(applyState && applyState.done);
    });

    window.addEventListener('popstate', onApplyPop);

    /* Keep focus inside the dialog while it is open. */
    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Tab' || root.hidden) return;
      var panel = $('[data-apply-panel]');
      var focusable = $$('button, [href], input, select, textarea', panel)
        .filter(function (el) { return !el.disabled && el.offsetParent !== null; });
      if (!focusable.length) return;
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  /* Apply opens the wizard. */
  function applyJob(id) {
    openApply(id);
  }

  /* ------------------------------------------------------------------------
     6. Visa status lookup
     ------------------------------------------------------------------------ */
  function initVisa() {
    var form = $('[data-visa-form]');
    var out  = $('[data-visa-result]');
    if (!form || !out) return;

    var input = $('#visa-key');
    var button = $('button[type="submit"]', form);
    var panel = form.closest('.panel');

    /* "ary 7k2m9qx4" and "ARY-7K2M-9QX4" are the same key. */
    function normalizeKey(value) {
      var bare = value.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^ARY/, '');
      if (/^\d{4}$/.test(bare)) return 'ARY-' + bare;                       // legacy demo keys
      if (/^[A-Z0-9]{8}$/.test(bare)) return 'ARY-' + bare.slice(0, 4) + '-' + bare.slice(4);
      return 'ARY-' + bare;
    }

    /* Re-inserting the markup restarts every entrance animation inside it. */
    function show(html) {
      out.hidden = false;
      out.innerHTML = html;
      void out.offsetWidth;
      wireResult();
    }

    /* Copy button on the reference number, added after each render. */
    function wireResult() {
      var copy = $('[data-copy]', out);
      if (!copy) return;

      copy.addEventListener('click', function () {
        var value = copy.getAttribute('data-copy');
        var done = function () {
          copy.classList.add('is-copied');
          copy.textContent = 'Copied';
          toast('Reference number copied', 'ok');
          window.setTimeout(function () {
            copy.classList.remove('is-copied');
            copy.textContent = 'Copy';
          }, 1800);
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(value).then(done, function () {
            toast('Could not copy — select the text instead', 'warn');
          });
        } else {
          toast('Copying is not supported in this browser', 'warn');
        }
      });
    }

    function notFound(raw) {
      show(notFoundMarkup(
        'We could not find a file with the key <strong>' + escapeHtml(raw) + '</strong>. ' +
        'Check the key your case officer sent you, or contact us.'
      ));
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();

      var raw = input.value.trim();
      if (!raw) {
        show(notFoundMarkup('Please enter your visa key to continue.'));
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }

      input.removeAttribute('aria-invalid');
      var key = normalizeKey(raw);

      /* No bot deployed yet — fall back to the built-in demo records. */
      if (!STATUS_API) {
        var demo = VISA_RECORDS[key];
        if (demo) show(resultMarkup(key, demo)); else notFound(raw);
        return;
      }

      setBusy(button, true);
      if (panel) panel.classList.add('is-loading');
      show('<p class="status-loading">Checking your file…</p>');

      fetch(STATUS_API + '?key=' + encodeURIComponent(key), { headers: { 'Accept': 'application/json' } })
        .then(function (res) {
          if (res.status === 404) return null;
          if (res.status === 429) throw new Error('Too many attempts. Please wait a minute and try again.');
          if (!res.ok) throw new Error('The status service is not responding.');
          return res.json();
        })
        .then(function (record) {
          /* Not in the bot? It may still be one of the built-in demo keys,
             which keeps the site demonstrable while you are setting things up. */
          if (!record) record = VISA_RECORDS[key];
          if (record) show(resultMarkup(record.key || key, record)); else notFound(raw);
        })
        .catch(function (err) {
          /* Service unreachable (bot not running, network down). Demo keys
             should still answer rather than showing a scary error. */
          var demo = VISA_RECORDS[key];
          if (demo) { show(resultMarkup(key, demo)); return; }
          show(notFoundMarkup(escapeHtml(err.message) +
            ' You can also ask your case officer directly on WhatsApp.'));
        })
        .then(function () {
          setBusy(button, false);
          if (panel) panel.classList.remove('is-loading');
        });
    });

    /* Only render a row when the bot actually sent that field. */
    function row(label, value) {
      return value ? '<div><dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd></div>' : '';
    }

    function resultMarkup(key, r) {
      /* --i drives the staggered fill of the progress track in CSS.
         is-current marks the segment the file is sitting on right now. */
      var steps = VISA_STEPS.map(function (label, i) {
        var cls = [];
        if (i < r.step) cls.push('is-done');
        if (i === r.step - 1) cls.push('is-current');
        return '<li class="' + cls.join(' ') + '" style="--i:' + i + '">' +
                 '<span class="step-n">Step ' + (i + 1) + '</span>' + escapeHtml(label) +
               '</li>';
      }).join('');

      var docs = r.docs
        ? '<ul class="status-docs">' + r.docs.map(function (d, i) {
            return '<li style="--i:' + i + '">' + escapeHtml(d) + '</li>';
          }).join('') + '</ul>'
        : '';

      return '' +
        '<div class="status-head">' +
          '<span class="status-pill" data-code="' + r.code + '">' + escapeHtml(r.status) + '</span>' +
          '<span class="status-updated">Last updated: ' + formatDate(r.updated) + '</span>' +
        '</div>' +
        '<dl class="status-meta">' +
          '<div><dt>Reference number</dt><dd>' + escapeHtml(key) +
            '<button type="button" class="copy-btn" data-copy="' + escapeHtml(key) + '">Copy</button>' +
          '</dd></div>' +
          row('Name', r.name) +
          row('Nationality', r.nationality) +
          '<div><dt>Application route</dt><dd>' + escapeHtml(r.route) + '</dd></div>' +
          '<div><dt>Submitted on</dt><dd>' + formatDate(r.submitted) + '</dd></div>' +
          '<div><dt>Current stage</dt><dd>' + escapeHtml(VISA_STEPS[Math.min(r.step, VISA_STEPS.length) - 1]) + '</dd></div>' +
        '</dl>' +
        '<ol class="status-steps">' + steps + '</ol>' +
        '<p class="status-note"><strong>What this means:</strong> ' + escapeHtml(r.note) + '</p>' +
        docs +
        '<a class="btn btn--outline btn--block" href="https://wa.me/9647500000000">Message my case officer</a>';
    }

    function notFoundMarkup(msg) {
      return '' +
        '<div class="status-head">' +
          '<span class="status-pill" data-code="none">No file found</span>' +
        '</div>' +
        '<p class="status-note">' + msg + '</p>' +
        '<a class="btn btn--outline btn--block" href="#contact">Contact our team</a>';
    }
  }

  /* ------------------------------------------------------------------------
     7. Contact form  (front-end validation only — connect your own backend)
     ------------------------------------------------------------------------ */
  /* Fills the message box when the visitor arrived from an "Apply Now" button
     (contact.html?job=ARY-1042) or an employer CTA (contact.html?topic=employer). */
  function initContactPrefill() {
    var message = $('#c-message');
    var note = $('[data-apply-note]');
    if (!message) return;

    var params = new URLSearchParams(window.location.search);
    var jobId = params.get('job');
    var topic = params.get('topic');

    if (jobId) {
      var job = JOBS.filter(function (j) { return j.id === jobId; })[0];
      if (!job) return;

      message.value =
        'I would like to apply for: ' + job.title + ' — ' + job.city + ', ' + job.country +
        ' (Ref ' + job.id + ').\n\nMy experience: ';

      if (note) {
        note.hidden = false;
        note.innerHTML = 'You are applying for <strong>' + escapeHtml(job.title) + '</strong> in ' +
                         escapeHtml(job.city) + ', ' + escapeHtml(job.country) +
                         '. <a href="jobs.html">Choose a different job</a>';
      }
    } else if (topic === 'employer') {
      message.value =
        'We would like to hire through Aryos Group.\n\n' +
        'Company: \nRoles needed: \nNumber of workers: \nPreferred start date: ';

      if (note) {
        note.hidden = false;
        note.textContent = 'Employer enquiry — tell us the roles, quantity and start date.';
      }
    } else {
      return;
    }

    var name = $('#c-name');
    if (name && !name.value) name.focus({ preventScroll: true });
  }

  function initContact() {
    var form = $('[data-contact-form]');
    if (!form) return;

    var statusEl = $('[data-contact-status]');

    var rules = [
      { id: 'c-name',    test: function (v) { return v.trim().length >= 2; },  msg: 'Please enter your full name.' },
      { id: 'c-phone',   test: function (v) { return v.replace(/[^\d]/g, '').length >= 7; }, msg: 'Please enter a phone number we can reach you on.' },
      { id: 'c-message', test: function (v) { return v.trim().length >= 10; }, msg: 'Please tell us a little about your profession and goal.' }
    ];

    function validateField(rule) {
      var field = document.getElementById(rule.id);
      var errorEl = $('[data-error-for="' + rule.id + '"]');
      var ok = rule.test(field.value);

      field.setAttribute('aria-invalid', String(!ok));
      if (errorEl) {
        errorEl.textContent = ok ? '' : rule.msg;
        errorEl.hidden = ok;
      }
      return ok;
    }

    rules.forEach(function (rule) {
      var field = document.getElementById(rule.id);
      field.addEventListener('blur', function () { validateField(rule); });
      field.addEventListener('input', function () {
        if (field.getAttribute('aria-invalid') === 'true') validateField(rule);
      });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();

      var firstInvalid = null;
      rules.forEach(function (rule) {
        var ok = validateField(rule);
        if (!ok && !firstInvalid) firstInvalid = document.getElementById(rule.id);
      });

      if (firstInvalid) {
        if (statusEl) statusEl.hidden = true;
        toast('Please check the highlighted fields', 'warn');
        firstInvalid.focus();
        scrollToEl(firstInvalid);
        return;
      }

      /* No backend is connected: this only confirms the form on screen.
         The short delay makes the submit feel like a real round trip rather
         than an instant, unbelievable jump. */
      var submitBtn = $('button[type="submit"]', form);
      setBusy(submitBtn, true);

      window.setTimeout(function () {
        setBusy(submitBtn, false);

        if (statusEl) {
          statusEl.hidden = false;
          statusEl.textContent = 'Thank you. Your message is ready to be sent — connect this form to your email service to receive it.';
          void statusEl.offsetWidth;
        }
        var note = $('[data-apply-note]');
        if (note) note.hidden = true;
        form.reset();
        toast('Message prepared — we reply within 48 hours', 'ok');
        scrollToEl(statusEl);
      }, motionOK() ? 700 : 0);
    });
  }

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */

  /* Called after any batch of markup is injected: applies the stagger delays
     the new elements declare, then hands them to the reveal observer. Safe to
     call repeatedly — elements already revealed are skipped. */
  function afterRender() {
    $$('[data-reveal-group]').forEach(function (group) {
      applyStagger(group, Number(group.getAttribute('data-reveal-group')) || 70);
    });
    observeReveals();
    window.setTimeout(observeReveals, 400);
  }

  function init() {
    var year = $('[data-year]');
    if (year) year.textContent = new Date().getFullYear();

    /* Each init exits quietly when its markup is absent, so one script
       serves every page: index, jobs, visa, employers and contact. */
    initHeader();
    initBack();
    initHero();
    initVisa();
    initApply();

    /* Motion first for the parts that exist already, so the hero and page
       header animate while the vacancies are still being fetched. */
    initRipples();
    initScrollUi();

    /* Everything that reads JOBS waits for the live list — or for the fetch
       to fail, in which case the built-in samples are already in place. */
    loadJobs(function () {
      initRegions();        /* must run before the counts look for [data-count] */
      initCountryCounts();
      initFeaturedJobs();
      initJobs();
      initContactPrefill();
      initContact();
      afterRender();
    });

    /* Reveal what is already in the markup while the fetch is in flight. */
    afterRender();

    /* If the OS motion setting changes mid-visit, reveal anything still hidden. */
    var onMotionChange = function () {
      if (reduceMotion.matches) {
        $$('[data-reveal]').forEach(function (el) { el.classList.add('is-in', 'is-settled'); });
      }
    };
    if (reduceMotion.addEventListener) reduceMotion.addEventListener('change', onMotionChange);
    else if (reduceMotion.addListener) reduceMotion.addListener(onMotionChange);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

