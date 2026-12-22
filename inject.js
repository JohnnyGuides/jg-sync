// JG Sync bookmarklet: this is the entirety of what runs on the video page.
(() => {
  'use strict';

  if (window.__jgSync) {
    window.__jgSync.show();
    return;
  }

  const PANEL_ORIGIN = 'https://johnnyguides.com';
  const PROTOCOL = 1;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const capture = { capture: true, signal };

  const touch = matchMedia('(pointer:coarse)').matches && innerWidth < 950;
  const viewportWidth = () => window.visualViewport?.width || innerWidth;

  // On a phone: bottom right of what's visible (less than the window when zoomed in or typing).
  const placeTouch = () => {
    if (!touch) return;

    if (frame.offsetHeight > roomHeight()) frame.style.height = roomHeight() + 'px';
    if (frame.offsetWidth > viewportWidth() - 12) frame.style.width = viewportWidth() - 12 + 'px';

    const viewport = window.visualViewport;
    const hiddenRight = innerWidth - viewportWidth() - (viewport?.offsetLeft || 0);
    const hiddenBelow = innerHeight - (viewport?.height || innerHeight) - (viewport?.offsetTop || 0);

    // A closed pill sits above the player's control bar (volume, fullscreen, menu) when that
    // bar is near the bottom of the screen, so it never covers them.
    let lift = 0;
    if (video && !panelOpen) {
      const player = video.getBoundingClientRect();
      const visibleBottom = innerHeight - Math.max(0, hiddenBelow);
      const controlsTop = player.bottom - 56;
      if (player.bottom > visibleBottom - 60 && controlsTop < visibleBottom && controlsTop > 0) {
        lift = visibleBottom - controlsTop;
      }
    }

    frame.style.top = 'auto';
    frame.style.right = Math.max(6, hiddenRight + 6) + 'px';
    frame.style.bottom = lift
      ? Math.max(0, hiddenBelow) + lift + 6 + 'px'
      : `calc(${Math.max(0, hiddenBelow)}px + max(12px, env(safe-area-inset-bottom)))`;
  };

  const frame = document.createElement('iframe');
  // The run id lets the panel remember its Pause when moving the frame reloads it.
  frame.src = PANEL_ORIGIN + '/sync/panel#run=' + Math.random().toString(36).slice(2, 12);
  frame.title = 'Johnny Guides sync';
  frame.allow = 'clipboard-write';
  frame.setAttribute('allowtransparency', 'true');

  // Until a video plays the panel floats in the top right corner, below the site's sticky
  // header if there is one (avatar, menus).
  const floatTop = () => {
    for (const el of document.elementsFromPoint(innerWidth - 60, 8)) {
      if (el === frame || el === document.body || el === document.documentElement) continue;

      for (let ancestor = el; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const position = getComputedStyle(ancestor).position;
        if (position !== 'fixed' && position !== 'sticky') continue;

        const bottom = ancestor.getBoundingClientRect().bottom;
        if (bottom > 0 && bottom < 160) return Math.round(bottom) + 8;
      }
    }
    return 6;
  };
  let floatingTop = floatTop();

  Object.assign(frame.style, {
    position: 'fixed',
    top: floatingTop + 'px',
    right: '6px',
    width: '200px',
    height: '40px',
    border: '0',
    margin: '0',
    padding: '0',
    background: 'transparent',
    colorScheme: 'normal',
    zIndex: '2147483646',
    transition: 'opacity .25s',
  });
  if (touch) {
    frame.style.top = 'auto';
    frame.style.bottom = 'max(12px, env(safe-area-inset-bottom))';
  }

  // The video being synced, and the element around it that the panel sits in.
  let video = null;
  let box = null;
  let captionVideo = null;
  let captionUrl;
  let captionVersion = 1;

  function captionSource() {
    const url = video?.currentSrc;
    if (video !== captionVideo || url !== captionUrl) {
      captionVideo = video;
      captionUrl = url;
      captionVersion++;
    }
    return captionVersion;
  }

  let panelReady = false;
  let panelOpen = false;
  let panelHovered = false;
  let pillShown = true;

  let lastMove = 0;
  const wake = () => { lastMove = Date.now(); };

  const MEDIA_EVENTS = [
    'play', 'playing', 'pause', 'seeking', 'seeked', 'waiting',
    'ratechange', 'ended', 'timeupdate', 'emptied', 'error',
  ];

  // Where the ids come from:
  //   OnlyFans   player class "video-<media>-<post>-dimensions", or the post link /<id>/<user>
  //   Fansly     data-media-id, and the post link /post/<id>
  //   ManyVids   /Video/<id>
  //   Pornhub    ?viewkey=
  //   JohnnyGuides.com    /watch/<slug>
  // In a feed it's the one post link around the player, on a post's own page the URL.
  const POST_LINK = /^\/(?:post\/(\d+)|(\d+)\/[^/]+\/?)$/;

  // Walks up from an element to the single post link around it. Once a container holds a
  // second video or a second post, we are out of the post and in the feed.
  const postAround = (start) => {
    let el = start;

    for (let depth = 0; el && el !== document.body && depth < 14; depth++) {
      if (hasMultipleVideos(el)) break;

      const ids = postIds(el);
      if (ids.size > 1) break;
      if (ids.size === 1) return [...ids][0];

      el = el.parentElement;
    }
    return null;
  };

  // don't cache this. feeds reuse the same <video> for other posts and links show up late
  const linkedPost = (v) => postAround(v.parentElement);

  // Fansly's media viewer has no post link at all. Take the post that was clicked to open it
  // (within a minute) and keep it for as long as the same source plays.
  let clicked = null;
  let viewed = null;

  // When the viewer last clicked or pressed a key. A play right after that is theirs
  // and not autoplay.
  let lastInput = 0;

  const onPointerDown = (e) => {
    lastInput = Date.now();

    const id = e.target instanceof Element && postAround(e.target);
    if (id) clicked = { id, at: Date.now() };
  };

  const onKeyDown = () => {
    lastInput = Date.now();
  };

  document.addEventListener('pointerdown', onPointerDown, capture);
  document.addEventListener('keydown', onKeyDown, capture);

  const viewerPost = (v) => {
    if (viewed && viewed.v === v && viewed.src === v.currentSrc) return viewed.id;

    if (v !== video || !clicked || Date.now() - clicked.at >= 60000) return null;
    if (!v.closest('[class*="modal"]')) return null;

    viewed = { v, src: v.currentSrc, id: clicked.id };
    clicked = null;
    return viewed.id;
  };

  const idsOf = (v) => {
    const player = v && v.closest('.video-js');
    const inClass = /(?:^|\s)video-(\d+)-(\d+)-dimensions(?:\s|$)/.exec(player && player.className || '');
    if (inClass) return { mediaId: inClass[1], postId: inClass[2] };

    // Fansly: the media id is on every attachment, the post id comes from the links around it
    const attachment = v && v.closest('[data-media-id]');
    const attachmentId = attachment ? attachment.getAttribute('data-media-id') : '';
    const mediaId = /^\d+$/.test(attachmentId) ? attachmentId : null;

    const linked = v && (linkedPost(v) || viewerPost(v));
    if (linked) return { mediaId, postId: linked };

    const path = location.pathname;
    const inPath = (pattern) => (pattern.exec(path) || [])[1];
    const postId = inPath(/\/post\/(\d+)/)
      || inPath(/^\/Video\/(\d+)/i)
      || new URLSearchParams(location.search).get('viewkey')
      || inPath(/^\/watch\/([a-z0-9_-]+)/i)
      || inPath(/^\/(\d+)\/[^/]+\/?$/);

    return { mediaId, postId: postId || null };
  };

  const inPlayer = () => box && frame.parentNode === box;

  // Height the panel has inside the player, which leaves about 64px at the bottom for the
  // seek bar and buttons.
  const playerRoom = () => box.clientHeight - 6 - 64;

  // The open card is often taller than the player. Then the frame goes into the browser's top
  // layer, where it can hang out below the player without anything on the page clipping it.
  const canPopOut = !touch && 'popover' in frame;
  const poppedOut = () => frame.matches(':popover-open');

  // Height the panel can have: the window's when the frame can pop out, else the player's.
  // In fullscreen it stays inside the player.
  const roomHeight = () => {
    let height = innerHeight - floatingTop - 12;
    if (touch) height = (visualViewport?.height || innerHeight) - 90;
    else if (inPlayer() && canPopOut && !document.fullscreenElement) height = Math.max(height, playerRoom());
    else if (inPlayer()) height = playerRoom();

    return Math.max(40, Math.round(height));
  };

  // How far the frame sits from the player's right edge. dodge() moves it.
  let inset = 6;

  // Popped out, the frame follows the same player corner in page coordinates.
  const placePopover = () => {
    if (!poppedOut()) {
      frame.popover = 'manual';
      frame.showPopover();
    }

    const boxRect = box.getBoundingClientRect();
    const right = document.documentElement.clientWidth - boxRect.right - scrollX + inset;

    // Some pages can't scroll, so the whole card has to fit on screen. When the player sits
    // low, the card moves up just far enough.
    const lowest = innerHeight - frame.offsetHeight - 12;
    const top = Math.max(floatingTop, Math.min(boxRect.top + 6, lowest));

    Object.assign(frame.style, {
      position: 'absolute',
      top: top + scrollY + 'px',
      right: right + 'px',
      bottom: 'auto',
      left: 'auto',
    });
  };

  const placeFrame = () => {
    if (touch || !inPlayer()) return;

    const tooTall = frame.offsetHeight > playerRoom();

    // Once out it stays out until the card closes, so it doesn't flip while the card changes height.
    const out = canPopOut && !document.fullscreenElement && (tooTall || (poppedOut() && panelOpen));
    if (out) return placePopover();

    frame.removeAttribute('popover');
    Object.assign(frame.style, {
      position: 'absolute',
      top: '6px',
      right: inset + 'px',
      bottom: '',
      left: '',
    });
  };

  // The page scrolling moves the frame by itself. This is for players inside a scrolling element.
  const followPlayer = () => {
    if (poppedOut()) placeFrame();
  };

  document.addEventListener('scroll', followPlayer, capture);

  // The width matters because the settings open beside the card on a short, wide player.
  const roomWidth = () => {
    let width = viewportWidth() - 12;
    if (!touch) width = Math.min(640, inPlayer() ? box.clientWidth - 12 : innerWidth - 12);

    return Math.max(40, Math.round(width));
  };

  // The id lookup walks the page, which is slow on long feeds. Once a second is enough
  // (the time goes out much more often).
  let idCache = null;
  const idsNow = (v) => {
    const fresh = idCache
      && idCache.v === v
      && idCache.src === v.currentSrc
      && Date.now() - idCache.at <= 1000;
    if (!fresh) idCache = { v, src: v.currentSrc, at: Date.now(), ...idsOf(v) };

    return { mediaId: idCache.mediaId, postId: idCache.postId };
  };

  const send = () => {
    if (!panelReady || !frame.contentWindow) return;

    const state = {
      type: 'state',
      v: PROTOCOL,
      captionDrag: true,
      captionMask: captionSource(),
      captionMaskReady: maskMatchesVideo() && !!videoPicture(),
      playerCredits: true,
      postId: null,
      mediaId: null,
      t: 0,
      rate: 1,
      paused: true,
      waiting: false,
      room: roomHeight(),
      roomW: roomWidth(),
      viewportWidth: viewportWidth(),
    };

    if (video) {
      Object.assign(state, idsNow(video));
      state.t = video.currentTime;
      state.rate = video.playbackRate;
      state.paused = video.paused || video.ended;
      // a media error freezes the picture without pausing it, the toy has to stop then too
      state.waiting = video.seeking || video.readyState < 3 || !!video.error;
    }

    frame.contentWindow.postMessage(state, PANEL_ORIGIN);
  };

  // Hover previews and teaser clips are skipped, their timeline isn't the video's.
  const isMainVideo = (v) => {
    if (/videoPreviewEl|Teaser/i.test(v.className)) return false;
    return v.getBoundingClientRect().width >= 320;
  };

  const playingVideo = () => [...document.querySelectorAll('video')].find((v) => !v.paused && isMainVideo(v));

  // Some players (Fansly) put click-catching layers next to the video. Go up to the outermost
  // ancestor that's still the video's size, so the panel ends up above them.
  const playerBox = (v) => {
    const videoRect = v.getBoundingClientRect();
    let best = v.parentElement;

    for (let el = best; el && el !== document.body; el = el.parentElement) {
      const rect = el.getBoundingClientRect();
      if (Math.abs(rect.width - videoRect.width) > 4) break;
      if (Math.abs(rect.height - videoRect.height) > 60) break;
      best = el;
    }
    return best;
  };

  // Moving an iframe reloads it (the panel then reconnects, if the viewer had connected).
  // moveBefore doesn't reload, but only Chrome 133+ has it.
  // Afterwards slide the frame from the old spot to the new one.
  let slideFrom = null;

  const moveTo = (parent) => {
    slideFrom = frame.isConnected ? frame.getBoundingClientRect() : null;

    if (frame.isConnected && parent.moveBefore) {
      try {
        parent.moveBefore(frame, null);
        return;
      } catch {
        // didn't work here, so it's the reload after all
      }
    }

    panelReady = false;
    slideFrom = null;
    parent.appendChild(frame);
  };

  const glide = () => {
    if (!slideFrom) return;

    const to = frame.getBoundingClientRect();
    const dx = slideFrom.left - to.left;
    const dy = slideFrom.top - to.top;
    slideFrom = null;

    if (Math.abs(dx) + Math.abs(dy) > 2) {
      frame.animate(
        [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }],
        { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
    }
  };

  // Subtitles and credit links are drawn inside the player box, so they show in fullscreen too.
  // Cues are [startMs, endMs, text]. Cue and credit times are in milliseconds.
  let cues = null;
  let burnedCues = [];
  let burnedSource;
  let burnedDuration = null;
  let paintRequest = 0;
  let captionStyled = '';
  let look = {
    color: '#ffffff',
    size: 100,
    text: 100,
    back: 50,
    place: 'bottom',
    lift: 10,
    delay: 0,
  };

  const caption = document.createElement('div');
  caption.className = 'jg-sync-caption';
  const captionText = caption.appendChild(document.createElement('span'));
  let captionDrag = null;

  const creditSurface = {
    background: 'rgba(22,22,24,.92)',
    border: '1px solid rgba(255,255,255,.3)',
    boxShadow: '0 0 0 1px rgba(0,0,0,.5), 0 2px 6px rgba(0,0,0,.35)',
  };

  function createCreditControls(touch) {
    const inset = touch ? '8px' : '14px';
    const controls = document.createElement('div');
    controls.className = 'jg-sync-credits';
    Object.assign(controls.style, {
      position: 'absolute',
      left: inset,
      top: inset,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'flex-start',
      maxHeight: 'calc(100% - ' + inset + ')',
      zIndex: '2147483645',
      maxWidth: touch ? 'calc(100% - 16px)' : 'min(220px, 46%)',
      font: '13px/1.35 system-ui, sans-serif',
      color: '#f1efe8',
    });
    return controls;
  }

  function createCreditBadge(touch) {
    const badge = document.createElement('div');
    badge.className = 'jg-sync-credit-badge';
    Object.assign(badge.style, creditSurface, {
      display: 'flex',
      flexShrink: '0',
      alignItems: 'center',
      position: 'relative',
      width: 'max-content',
      boxSizing: 'border-box',
      borderRadius: '999px',
      minHeight: touch ? '44px' : '34px',
      maxWidth: '100%',
      padding: '5px 12px',
      color: 'inherit',
      font: 'inherit',
      overflow: 'hidden',
      textAlign: 'left',
      whiteSpace: 'pre-line',
      overflowWrap: 'anywhere',
    });
    return badge;
  }

  function createCreditButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    Object.assign(button.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      padding: '0',
      border: '0',
      borderRadius: 'inherit',
      background: 'transparent',
      cursor: 'pointer',
    });
    return button;
  }

  function createCreditList() {
    const list = document.createElement('div');
    list.className = 'jg-sync-credit-list';
    list.tabIndex = 0;
    list.setAttribute('aria-label', 'Credits');
    list.hidden = true;
    list.inert = true;
    Object.assign(list.style, creditSurface, {
      borderRadius: '12px',
      marginTop: '7px',
      padding: '10px 12px',
      width: 'min(260px, calc(100vw - 32px))',
      boxSizing: 'border-box',
      maxHeight: '36vh',
      minHeight: '0',
      overflow: 'auto',
      colorScheme: 'dark',
      scrollbarWidth: 'thin',
      scrollbarColor: 'rgba(255, 255, 255, .25) transparent',
      overscrollBehavior: 'contain',
      overflowWrap: 'anywhere',
    });
    return list;
  }

  function sourceLink(url) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    Object.assign(link.style, { color: 'inherit', textDecoration: 'none' });
    return link;
  }

  function sourceArrow(text = '↗') {
    const arrow = document.createElement('span');
    arrow.textContent = text;
    arrow.setAttribute('aria-hidden', 'true');
    arrow.style.color = '#a3d8f4';
    return arrow;
  }

  function renderCreditEntry(credit, index) {
    const item = document.createElement('div');
    item.style.padding = '5px 0';
    if (index) item.style.borderTop = '1px solid rgba(255, 255, 255, .15)';
    if (credit.description) {
      item.textContent = credit.description;
      item.style.whiteSpace = 'pre-line';
      return item;
    }

    const title = document.createElement('strong');
    title.textContent = credit.title;
    if (credit.url) {
      const link = sourceLink(credit.url);
      Object.assign(link.style, { display: 'flex', justifyContent: 'space-between', gap: '8px' });
      link.append(title, sourceArrow());
      item.append(link);
    } else {
      item.append(title);
    }
    for (const role of credit.roles) {
      const row = item.appendChild(document.createElement('div'));
      row.textContent = role;
    }
    return item;
  }

  class PlayerCredits {
    constructor(touch, onToggle) {
      this.element = createCreditControls(touch);
      this.badge = createCreditBadge(touch);
      this.button = createCreditButton();
      this.text = document.createElement('div');
      this.text.className = 'jg-sync-credit-text';
      Object.assign(this.text.style, { position: 'relative', pointerEvents: 'none', minWidth: '0' });
      this.list = createCreditList();
      this.badge.append(this.button, this.text);
      this.element.append(this.badge, this.list);

      this.entries = [];
      this.time = 0;
      this.timed = false;
      this.listOpen = false;
      this.onToggle = onToggle;
      this.button.onclick = () => this.setOpenFromUser(!this.listOpen);
      this.element.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !this.listOpen) return;
        event.stopPropagation();
        this.setOpenFromUser(false);
        this.button.focus();
      });

      // The player also listens for clicks on its overlay.
      for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) {
        this.element.addEventListener(type, (event) => event.stopPropagation());
      }
    }

    get hasEntries() { return this.entries.length > 0; }

    setEntries(next) {
      this.entries = next || [];
      this.timed = this.entries.some((credit) => credit.shown.length);
      this.list.replaceChildren(...this.entries.map(renderCreditEntry));
      if (!this.hasEntries) this.setOpen(false);
    }

    renderBadge(lines, credit) {
      const { badge, text, button } = this;
      const scriptIndex = lines.findIndex((line) => line.startsWith('Script by '));
      const rows = lines.map((line) => {
        const row = document.createElement('div');
        row.textContent = line;
        return row;
      });

      badge.style.paddingRight = credit?.url && scriptIndex < 0 ? '32px' : '12px';
      if (credit?.url) {
        const link = sourceLink(credit.url);
        link.style.pointerEvents = 'auto';
        if (scriptIndex >= 0) {
          const name = document.createElement('u');
          name.textContent = lines[scriptIndex].slice('Script by '.length);
          link.append(name, sourceArrow('\u00a0↗'));
          rows[scriptIndex].replaceChildren('Script by ', link);
        } else {
          Object.assign(link.style, { position: 'absolute', top: '-4px', left: '100%', padding: '4px 6px' });
          link.setAttribute('aria-label', credit.title);
          link.append(sourceArrow());
          rows.push(link);
        }
      }

      if (text.contains(document.activeElement)) button.focus({ preventScroll: true });
      text.replaceChildren(...rows);
    }

    renderAt(ms) {
      const { badge, text, button } = this;
      this.time = ms;
      const credit = !this.listOpen && this.timed
        ? this.entries.find((item) => item.shown.some(([start, end]) => start <= ms && ms < end)) ?? null
        : null;
      if (this.renderedCredit === credit) return;

      const lines = credit?.roles.length ? credit.roles : [credit?.label || 'Credits'];
      const label = lines.join('\n');
      const before = badge.getBoundingClientRect();
      this.resize?.cancel();
      this.resize = null;
      const hadLabel = this.renderedCredit !== undefined;
      this.renderedCredit = credit;
      button.setAttribute('aria-label', lines.join(' '));
      button.title = label === 'Credits' ? 'Show all credits' : label + ' · Show all credits';
      this.renderBadge(lines, credit);
      const after = badge.getBoundingClientRect();
      if (!hadLabel || !before.width) return;

      const motion = { duration: 180, easing: 'ease-out' };
      text.getAnimations().forEach(animation => animation.cancel());
      text.animate([{ opacity: .25, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }], motion);
      if (before.width !== after.width || before.height !== after.height) {
        this.resize = badge.animate(
          [before, after].map(({ width, height }) => ({ width: width + 'px', height: height + 'px' })),
          motion,
        );
      }
    }

    setOpen(open) {
      const { list, button } = this;
      if (this.listOpen === open) return;
      this.listOpen = open;
      list.inert = !open;
      button.setAttribute('aria-expanded', String(open));

      const closed = { opacity: 0, translate: '0 -5px' };
      const shown = { opacity: 1, translate: '0 0' };
      const style = getComputedStyle(list);
      const from = list.hidden ? closed : { opacity: style.opacity, translate: style.translate };
      this.listMotion?.cancel();
      list.hidden = false;
      if (list.getClientRects().length) {
        const motion = list.animate([from, open ? shown : closed], { duration: 180, easing: 'ease-out', fill: 'both' });
        this.listMotion = motion;
        motion.onfinish = () => {
          if (this.listMotion !== motion) return;
          list.hidden = !this.listOpen;
          motion.cancel();
          this.listMotion = null;
        };
      } else {
        list.hidden = !open;
        this.listMotion = null;
      }
      this.renderAt(this.time);
    }

    setOpenFromUser(open) {
      this.setOpen(open);
      this.onToggle?.(open);
    }
  }

  const playerCredits = new PlayerCredits(touch);

  const rgba = (hex, alpha) => {
    const red = parseInt(hex.slice(1, 3), 16);
    const green = parseInt(hex.slice(3, 5), 16);
    const blue = parseInt(hex.slice(5, 7), 16);
    return `rgba(${red},${green},${blue},${alpha})`;
  };

  const clamp = (value, min, max, fallback) => {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  };

  captionText.addEventListener('pointerdown', (e) => {
    if (!look.draggable || !box || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = captionText.getBoundingClientRect();
    captionDrag = {
      id: e.pointerId, x: e.clientX, y: e.clientY,
      offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top,
      point: null,
    };
    captionText.setPointerCapture(e.pointerId);
    captionText.style.cursor = 'grabbing';
  });

  captionText.addEventListener('pointermove', (e) => {
    const drag = captionDrag;
    if (!drag || e.pointerId !== drag.id) return;
    e.stopPropagation();
    if (!drag.point && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    if (!drag.point) {
      frame.contentWindow?.postMessage({ type: 'caption-position', dragging: true }, PANEL_ORIGIN);
    }
    const player = box.getBoundingClientRect();
    const rect = captionText.getBoundingClientRect();
    const width = Math.max(1, player.width - rect.width);
    const height = Math.max(1, player.height * (look.keepBottomClear ? .8 : 1) - rect.height);
    const x = clamp((e.clientX - drag.offsetX - player.left) / width * 100, 0, 100, 50);
    const y = clamp((e.clientY - drag.offsetY - player.top) / height * 100, 0, 100, 50);
    drag.point = { x, y };
    drawCaption(captionText.textContent);
  });

  const finishCaptionDrag = (save) => {
    if (!captionDrag) return;
    const drag = captionDrag;
    captionDrag = null;
    captionText.style.cursor = look.draggable ? 'grab' : '';
    if (captionText.hasPointerCapture(drag.id)) captionText.releasePointerCapture(drag.id);
    if (!drag.point) return;
    const point = save ? drag.point : null;
    if (point) look = { ...look, place: 'custom', custom: point };
    frame.contentWindow?.postMessage({ type: 'caption-position', ...point }, PANEL_ORIGIN);
  };

  captionText.addEventListener('pointerup', (e) => {
    if (e.pointerId !== captionDrag?.id) return;
    e.stopPropagation();
    finishCaptionDrag(true);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    captionText.addEventListener(type, (e) => {
      if (e.pointerId === captionDrag?.id) finishCaptionDrag(false);
    });
  }
  for (const type of ['mousedown', 'click', 'dblclick']) {
    captionText.addEventListener(type, (e) => e.stopPropagation());
  }

  const isTimeRange = (range) => Array.isArray(range)
    && Number.isFinite(range[0])
    && Number.isFinite(range[1])
    && range[1] > range[0];

  function samePicture(message) {
    if (!video || message.captionMask !== captionSource()) return false;
    const { mediaId, postId } = idsNow(video);
    return (mediaId?.toLowerCase() ?? null) === message.mediaId && (postId?.toLowerCase() ?? null) === message.postId;
  }

  function readBurnedLayout(message) {
    if (!samePicture(message) || !Array.isArray(message.burnedLayout)) return [];
    return message.burnedLayout.slice(0, 5000).filter(cue => isTimeRange(cue) && Array.isArray(cue[2])
      && cue[2].length > 0 && cue[2].length <= 4 && cue[2].every(rect => Array.isArray(rect)
        && rect.length === 4 && rect.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
        && rect[2] > rect[0] && rect[3] > rect[1]));
  }

  function maskMatchesVideo() {
    return !!video && burnedCues.length > 0 && burnedSource === video.currentSrc && video.readyState >= 2 && !video.error
      && (burnedDuration == null || Math.abs(video.duration * 1000 - burnedDuration) <= 750);
  }

  function burnedCueAt(time) {
    let low = 0;
    let high = burnedCues.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (burnedCues[mid][0] <= time) low = mid + 1;
      else high = mid;
    }
    const cue = burnedCues[low - 1];
    return cue && time < cue[1] ? cue : null;
  }

  const burnedMask = document.createElement('div');
  burnedMask.className = 'jg-sync-burned-mask';
  burnedMask.setAttribute('aria-hidden', 'true');
  Object.assign(burnedMask.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '2147483644' });
  // WebKit can leave cross-origin video sharp behind a backdrop filter even when CSS.supports passes.
  const maskUsesBackdrop = navigator.vendor === 'Google Inc.' && CSS.supports('backdrop-filter', 'blur(1px)');
  let maskTime = -1;
  let maskKey = '';
  let maskAnchor;

  function clearBurnedMask() {
    burnedMask.remove();
    maskKey = '';
    maskTime = -1;
    maskAnchor = null;
  }

  function videoPicture() {
    const style = getComputedStyle(video);
    const { videoWidth, videoHeight } = video;
    if (!videoWidth || !videoHeight || style.transform !== 'none') return null;
    const position = style.objectPosition.split(' ');
    if (position.length !== 2 || position.some(value => !/^-?[\d.]+(?:%|px)$/.test(value))) return null;

    const frame = video.getBoundingClientRect();
    const player = box.getBoundingClientRect();
    if (!frame.width || !frame.height || !player.width || !player.height) return null;
    const left = (frame.left - player.left) * box.offsetWidth / player.width - box.clientLeft + video.clientLeft + parseFloat(style.paddingLeft);
    const top = (frame.top - player.top) * box.offsetHeight / player.height - box.clientTop + video.clientTop + parseFloat(style.paddingTop);
    const frameWidth = video.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const frameHeight = video.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (frameWidth <= 0 || frameHeight <= 0) return null;
    const fit = Math.min(frameWidth / videoWidth, frameHeight / videoHeight);
    const scale = style.objectFit === 'cover' ? Math.max(frameWidth / videoWidth, frameHeight / videoHeight)
      : style.objectFit === 'scale-down' ? Math.min(fit, 1) : style.objectFit === 'none' ? 1 : fit;
    const width = style.objectFit === 'fill' ? frameWidth : videoWidth * scale;
    const height = style.objectFit === 'fill' ? frameHeight : videoHeight * scale;
    const offset = (value, room) => parseFloat(value) * (value.endsWith('%') ? room / 100 : 1);
    return { x: left + offset(position[0], frameWidth - width), y: top + offset(position[1], frameHeight - height),
      width, height, left, top, right: left + frameWidth, bottom: top + frameHeight };
  }

  function layoutMaskBands(lines, picture) {
    const { x, y, left, top, right, bottom, width, height } = picture;
    const margin = width * (.01 + look.blurMargin * .00024);
    const blur = width * .0055;
    const bleed = blur * 3;
    const feather = margin * .6;
    while (burnedMask.children.length < lines.length) {
      const band = document.createElement('div');
      if (!maskUsesBackdrop) band.append(document.createElement('canvas'));
      burnedMask.append(band);
    }
    for (const [i, band] of [...burnedMask.children].entries()) {
      const line = lines[i];
      band.hidden = !line;
      if (!line) continue;
      const bandLeft = Math.max(left, line.left - margin);
      const bandTop = Math.max(top, line.top - margin);
      const bandRight = Math.min(right, line.right + margin);
      const bandBottom = Math.min(bottom, line.bottom + margin);
      const fade = `transparent, #000 ${feather}px, #000 calc(100% - ${feather}px), transparent`;
      Object.assign(band.style, { position: 'absolute', overflow: 'hidden',
        left: bandLeft + 'px', top: bandTop + 'px', width: bandRight - bandLeft + 'px', height: bandBottom - bandTop + 'px',
        maskImage: `linear-gradient(to right, ${fade}), linear-gradient(${fade})`, maskComposite: 'intersect' });
      if (maskUsesBackdrop) {
        band.style.backdropFilter = `blur(${blur}px)`;
        continue;
      }

      const sx = Math.max(x, bandLeft - bleed);
      const sy = Math.max(y, bandTop - bleed);
      const sw = Math.min(x + width, bandRight + bleed) - sx;
      const sh = Math.min(y + height, bandBottom + bleed) - sy;
      const patch = band.firstElementChild;
      patch.crop = [(sx - x) / width, (sy - y) / height, sw / width, sh / height];
      patch.width = Math.ceil(sw * .65);
      patch.height = Math.ceil(sh * .65);
      Object.assign(patch.style, { position: 'absolute', maxWidth: 'none', maxHeight: 'none',
        width: sw + 'px', height: sh + 'px', left: sx - bandLeft + 'px', top: sy - bandTop + 'px', filter: `blur(${blur}px)` });
    }
  }

  function layoutBurnedMask(rects, picture) {
    const { x, y, width, height } = picture;
    const lines = rects.map(([left, top, right, bottom]) => ({
      left: Math.max(picture.left, x + left * width),
      top: Math.max(picture.top, y + top * height),
      right: Math.min(picture.right, x + right * width),
      bottom: Math.min(picture.bottom, y + bottom * height),
    })).filter(line => line.right > line.left && line.bottom > line.top);
    if (!lines.length) return null;

    const lastLine = lines.reduce((lowest, line) => line.bottom > lowest.bottom ? line : lowest);
    const center = (lastLine.left + lastLine.right) / 2;
    const room = Math.min(center - picture.left, picture.right - center);
    maskAnchor = {
      x: center,
      y: (lastLine.top + lastLine.bottom) / 2,
      width: Math.min((picture.right - picture.left) * .9, 2 * room),
      height,
    };
    layoutMaskBands(lines, picture);
    return maskAnchor;
  }

  function drawBurnedMask(row) {
    const picture = videoPicture();
    if (!picture || video.readyState < 2 || video.error) return null;
    const key = JSON.stringify([row[0], picture, look.blurMargin]);
    if (key !== maskKey) {
      maskKey = key;
      maskTime = -1;
      if (!layoutBurnedMask(row[2], picture)) return null;
    }

    if (burnedMask.parentNode !== box) box.append(burnedMask);
    if (maskUsesBackdrop) return maskAnchor;

    const time = video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime;
    if (maskTime === time) return maskAnchor;

    const { videoWidth, videoHeight } = video;
    try {
      for (const band of burnedMask.children) {
        if (band.hidden) continue;
        const patch = band.firstElementChild;
        const context = patch.getContext('2d');
        if (!context) return null;
        const [sx, sy, sw, sh] = patch.crop;
        context.drawImage(video, sx * videoWidth, sy * videoHeight, sw * videoWidth, sh * videoHeight, 0, 0, patch.width, patch.height);
      }
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      return null;
    }
    maskTime = time;
    return maskAnchor;
  }

  const drawCaption = (text, mask) => {
    if (caption.parentNode !== box) box.append(caption);
    if (captionText.textContent !== text) captionText.textContent = text;

    // The styles only need setting again when the look or the player's height changed.
    const point = captionDrag?.point || (look.place === 'custom' ? look.custom : null);
    const anchor = !point && look.place === 'bottom' ? mask : null;
    const fontSize = Math.max(12, Math.round((anchor?.height || box.clientHeight) * 0.045 * look.size / 100));
    const key = JSON.stringify([look, point, fontSize, anchor]);
    if (captionStyled === key) return;
    captionStyled = key;

    positionCaption(point, anchor, fontSize);
    styleCaptionText(point, anchor, fontSize);
  };

  function positionCaption(point, anchor, fontSize) {
    const place = look.place === 'bottom' && look.blurMargin != null && !anchor ? 'top' : look.place;
    let top = place === 'top' ? look.lift + '%' : '';
    let bottom = place === 'bottom' ? look.lift + '%' : '';
    if (anchor) {
      top = anchor.y + 'px';
      bottom = '';
    } else if (point) {
      top = '0';
      bottom = look.keepBottomClear ? '20%' : '0';
    }
    Object.assign(caption.style, {
      position: 'absolute',
      left: anchor ? anchor.x + 'px' : '0',
      right: anchor ? 'auto' : '0',
      width: anchor ? anchor.width + 'px' : '',
      fontSize: anchor ? fontSize + 'px' : '',
      transform: anchor ? 'translate(-50%, calc(.65em - 100%))' : '',
      top,
      bottom,
      padding: point || anchor ? '0' : '0 5%',
      textAlign: 'center',
      pointerEvents: 'none',
      touchAction: look.draggable ? 'none' : '',
      zIndex: '2147483645',
    });
  }

  function styleCaptionText(point, anchor, fontSize) {
    Object.assign(captionText.style, {
      position: point ? 'absolute' : '',
      left: point ? point.x + '%' : '',
      top: point ? point.y + '%' : '',
      transform: point ? `translate(-${point.x}%, -${point.y}%)` : '',
      maxWidth: point ? '90%' : '',
      width: point ? 'max-content' : '',
      pointerEvents: look.draggable ? 'auto' : '',
      userSelect: look.draggable ? 'none' : '',
      cursor: look.draggable ? (captionDrag ? 'grabbing' : 'grab') : '',
      whiteSpace: 'pre-line',
      font: `600 ${fontSize}px/1.3 system-ui,sans-serif`,
      color: rgba(look.color, look.text / 100),
      background: anchor ? 'transparent' : `rgba(0,0,0,${look.back / 100})`,
      padding: '.08em .35em',
      borderRadius: '.2em',
      webkitBoxDecorationBreak: 'clone',
      boxDecorationBreak: 'clone',
      textShadow: `0 1px 3px rgba(0,0,0,${0.9 * look.text / 100})`,
    });
  }

  let cardSource = null;
  let cardRegions = [];
  let drawnCards = '';
  const cards = document.createElement('div');
  cards.className = 'jg-sync-credit-replacements';
  Object.assign(cards.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '2147483643' });

  function clearCards() {
    cards.remove();
    cards.replaceChildren();
    drawnCards = '';
  }

  function setCards(message) {
    clearCards();
    cardSource = message;
    cardRegions = [];
    if (!samePicture(message) || !Array.isArray(message.entries)) return;
    for (const entry of message.entries.slice(0, 51)) {
      const picture = entry?.replacement;
      if (!picture || !Number.isSafeInteger(picture.durationMs) || typeof entry.title !== 'string'
          || !Array.isArray(entry.roles) || !Array.isArray(entry.shown)) continue;
      const lines = [entry.title, ...entry.roles.filter(line => typeof line === 'string').slice(0, 10)];
      for (const [start, end, boxes] of readBurnedLayout({ ...message, burnedLayout: picture.cues }).slice(0, 100)) {
        if (start < 0 || end > picture.durationMs || !entry.shown.some(w => isTimeRange(w) && w[0] <= start && end <= w[1])) continue;
        cardRegions.push({ start, end, boxes, lines, duration: picture.durationMs });
      }
    }
  }

  // Credits follow the picture clock even when captions are hidden or delayed.
  function drawCards() {
    if (!cardRegions.length) return;
    if (!box || !samePicture(cardSource) || video.readyState < 2 || video.error) return clearCards();
    const time = video.currentTime * 1000;
    const active = cardRegions.filter(r => r.start <= time && time < r.end && Math.abs(video.duration * 1000 - r.duration) <= 750);
    if (!active.length) return clearCards();
    const frame = videoPicture();
    if (!frame) return clearCards();
    const key = JSON.stringify([frame, active]);
    if (drawnCards === key && cards.parentNode === box) return;
    clearCards();
    drawnCards = key;
    box.append(cards);
    for (const { boxes, lines } of active) {
      const group = document.createElement('div');
      cards.append(group);
      for (const [i, [l, t, r, b]] of boxes.entries()) {
        const left = frame.x + l * frame.width, top = frame.y + t * frame.height;
        const width = (r - l) * frame.width, height = (b - t) * frame.height;
        if (left < frame.left || top < frame.top || left + width > frame.right || top + height > frame.bottom) {
          group.remove();
          break;
        }
        const band = document.createElement('div');
        band.textContent = i === boxes.length - 1 ? lines.slice(i).join(' · ') : (lines[i] || '');
        Object.assign(band.style, { position: 'absolute', left: left + 'px', top: top + 'px',
          width: width + 'px', height: height + 'px', background: '#101115', color: '#fff', overflow: 'hidden',
          textAlign: 'center', whiteSpace: 'nowrap', font: '600 ' + height * .78 + 'px/' + height + 'px Arial, sans-serif' });
        group.append(band);
        if (!band.textContent) { group.remove(); break; }
        const size = height * .78 * Math.min(1, width / band.scrollWidth);
        if (size < 8) { group.remove(); break; }
        band.style.fontSize = size + 'px';
      }
    }
  }

  const drawCredits = () => {
    drawCards();
    const overlay = playerCredits.element;
    if (!playerCredits.hasEntries || !video || !box) {
      overlay.remove();
      return;
    }

    if (overlay.parentNode !== box) box.append(overlay);
    playerCredits.renderAt(video.currentTime * 1000);
  };

  const requestPaint = () => {
    if (!paintRequest && video && box && (cues?.length || (playerCredits.timed && !video.paused && !video.ended))) {
      paintRequest = requestAnimationFrame(paint);
    }
  };

  const paint = () => {
    paintRequest = 0;
    if (!video || !box) return;

    if (cues?.length) {
      const time = video.currentTime * 1000;
      const cueTime = time - look.delay;
      const active = cues.filter(cue => cue[0] <= cueTime && cueTime < cue[1]);
      const text = active.map(cue => cue[2]).join('\n');
      const row = text && look.blurMargin != null && maskMatchesVideo() ? burnedCueAt(time) : null;
      const replacesCue = row && active.some(sub => sub[0] < row[1] && sub[1] > row[0]);
      const mask = replacesCue ? drawBurnedMask(row) : null;
      if (!mask) clearBurnedMask();
      if (text) drawCaption(text, mask);
      else if (!captionDrag) caption.remove();
    }

    if (playerCredits.timed) drawCredits();
    requestPaint();
  };

  const repaint = () => {
    if (!cues?.length) {
      finishCaptionDrag(false);
      caption.remove();
      clearBurnedMask();
    }
    drawCredits();
    requestPaint();
  };

  const unmount = () => {
    finishCaptionDrag(false);
    box?.removeEventListener('pointermove', wake, true);
    cancelAnimationFrame(paintRequest);
    paintRequest = 0;
    video = null;
    box = null;
    caption.remove();
    clearBurnedMask();
    burnedCues = [];
    cardRegions = [];
    clearCards();
    playerCredits.element.remove();
  };

  const mount = (v, into) => {
    finishCaptionDrag(false);
    if (v !== video) {
      cardRegions = [];
      clearCards();
      burnedCues = [];
      clearBurnedMask();
    }
    video = v;

    if (box) box.removeEventListener('pointermove', wake, true);
    box = into || playerBox(v);
    box.addEventListener('pointermove', wake, true);
    wake();
    makePositioned(box);

    // On a phone the frame stays fixed to the screen, it only has to be inside whatever
    // is fullscreen.
    const parent = touch ? (into || document.body) : box;
    if (frame.parentNode !== parent) moveTo(parent);

    if (touch) {
      frame.style.position = 'fixed';
      frame.style.top = 'auto';
      frame.style.bottom = 'max(12px, env(safe-area-inset-bottom))';
    } else {
      placeFrame();
    }

    glide();
    repaint();
    send();
  };

  const onMedia = (e) => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;

    if (e.type === 'play' && v !== video && isMainVideo(v)) {
      mount(v);
      return;
    }
    if (v !== video) return;
    if (e.type === 'seeked') maskTime = -1;
    if (playerCredits.timed) {
      drawCredits();
      requestPaint();
    }

    // viewer pressed play, tell the panel so its Pause lifts too
    if (e.type === 'play' && panelReady && Date.now() - lastInput < 1500) {
      frame.contentWindow?.postMessage({ type: 'played' }, PANEL_ORIGIN);
    }

    send();
  };

  for (const type of MEDIA_EVENTS) {
    document.addEventListener(type, onMedia, capture);
  }

  const resizeFrame = (message) => {
    panelOpen = !!message.open;

    const width = Math.max(+message.w || 0, 40);
    const height = Math.max(+message.h || 0, 30);
    const maxWidth = touch ? viewportWidth() - 12 : roomWidth();

    frame.style.width = Math.min(width, maxWidth) + 'px';
    frame.style.height = Math.min(height, roomHeight()) + 'px';
    placeTouch();
    placeFrame();

    // The player may have resized while paused.
    send();
  };

  const applySettings = (message) => {
    known = new Set(message.ids.map((id) => String(id).toLowerCase()));

    if (message.marks === 'on' || message.marks === 'off') badgeOn = message.marks === 'on';
    if (Number.isFinite(message.outline)) outlineAmount = Math.min(100, Math.max(0, message.outline));
    if (message.area === 'post' || message.area === 'video') outlineArea = message.area;
    if (['tl', 'tr', 'bl', 'br'].includes(message.corner)) corner = message.corner;
    if (COLORS[message.color]) [accent, glow] = COLORS[message.color];

    if (['around', 'whole', 'off'].includes(message.preview)) {
      preview = message.preview;
      strip.style.opacity = '0';
    }

    mark();
  };

  const readLook = (sent) => ({
    color: /^#[0-9a-f]{6}$/i.test(sent.color) ? sent.color : '#ffffff',
    size: clamp(sent.size, 50, 200, 100),
    text: clamp(sent.text, 10, 100, 100),
    back: clamp(sent.back, 0, 100, 50),
    place: sent.place === 'custom' && sent.draggable === true ? 'custom' : sent.place === 'top' ? 'top' : 'bottom',
    lift: clamp(sent.lift, 0, 45, 10),
    delay: clamp(sent.delay, -500, 500, 0),
    blurMargin: Number.isFinite(sent.blurMargin) ? clamp(sent.blurMargin, 0, 100, 0) : null,
    draggable: sent.draggable === true,
    keepBottomClear: sent.keepBottomClear === true,
    custom: {
      x: clamp(sent.custom?.x, 0, 100, 50),
      y: clamp(sent.custom?.y, 0, 100, 50),
    },
  });

  const readCredits = (sent) => {
    if (!Array.isArray(sent)) return [];

    return sent.slice(0, 51)
      .filter((link) => link && typeof (link.title ?? link.label) === 'string')
      .map((link) => ({
        url: typeof link.url === 'string' && /^https:\/\/[^\s"<>]+$/.test(link.url) ? link.url : '',
        title: (link.title ?? link.label).slice(0, 4000),
        label: (typeof link.label === 'string' ? link.label : link.title).slice(0, 100),
        description: typeof link.description === 'string' ? link.description.slice(0, 4000) : '',
        roles: Array.isArray(link.roles) ? link.roles.filter((role) => typeof role === 'string').slice(0, 10) : [],
        shown: Array.isArray(link.shown)
          ? link.shown.filter((range) => isTimeRange(range) && range[0] >= 0).slice(0, 20)
          : [],
      }));
  };

  function applyHeat(message) {
    heat = null;
    if (Array.isArray(message.acts) && message.acts.length >= 4) {
      heat = Float64Array.from(message.acts, Number);
    }
    strip.dataset.key = '';
  }

  function applySubtitles(message) {
    cues = null;
    if (Array.isArray(message.cues)) {
      cues = message.cues.filter((cue) => isTimeRange(cue) && typeof cue[2] === 'string');
    }
    clearBurnedMask();
    burnedSource = video?.currentSrc;
    burnedDuration = Number.isInteger(message.burnedDuration) ? message.burnedDuration : null;
    burnedCues = readBurnedLayout(message);
    repaint();
    send();
  }

  const onMessage = (e) => {
    if (e.source !== frame.contentWindow || e.origin !== PANEL_ORIGIN) return;

    const message = e.data || {};
    switch (message.type) {
      case 'hello':
        panelReady = true;
        send();
        break;
      case 'size':
        return resizeFrame(message);
      case 'hover':
        panelHovered = !!message.on;
        break;
      case 'ids':
        if (Array.isArray(message.ids)) applySettings(message);
        break;
      case 'heat':
        return applyHeat(message);
      case 'subs':
        return applySubtitles(message);
      case 'look':
        if (message.look) look = readLook(message.look);
        break;
      case 'credits':
        if (message.captionMask && !samePicture(message)) break;
        setCards(message);
        playerCredits.setEntries(readCredits(message.entries ?? message.links));
        repaint();
        break;
      case 'pause':
        video?.pause();
        break;
      case 'play':
        video?.play()?.catch(() => {});
        break;
      case 'close':
        teardown();
        break;
    }
  };

  window.addEventListener('message', onMessage, { signal });

  frame.addEventListener('load', () => {
    panelReady = true;
    send();
  }, { signal });

  // Sync badge on every video, Fansly attachment and thumbnail that has a script.
  // The playing video has the pill instead.
  let known = new Set();
  const isKnown = (id) => !!id && known.has(String(id).toLowerCase());

  // Both go from an element on the page to what we added inside it. For an outline that
  // element is the media box, the player or the whole post.
  const badges = new Map();
  const rings = new Map();

  const WAVE_ICON = '<svg viewBox="0 0 24 24" width="1.25em" height="1.25em" fill="none" stroke="#fff" '
    + 'stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M2 12c2.2-6 4.4-6 6.6 0s4.4 6 6.6 0 4.4-6 6.6 0"/></svg>';

  const COLORS = {
    blue: ['#2b7bff', '43,123,255'],
    pink: ['#e70d9e', '231,13,158'],
  };

  // these all come from the panel's Look settings
  let [accent, glow] = COLORS.pink;
  let badgeOn = true;
  let outlineAmount = 75;
  let outlineArea = 'video';
  let corner = 'tr';

  // The outline grows out of the badge's corner in two arms, one along each edge, and each
  // arm fades out at its end. outlineAmount is how far they get (at 100 they meet).
  const ringBackground = (width, height, fromCorner, amount) => {
    const armLength = amount * (width + height);
    const fadeLength = amount >= 1 ? 0 : Math.min(160, armLength * 0.7);
    const clear = `rgba(${glow},0)`;

    // One side of the box as a gradient. An arm covers two sides, and `usedLength` is how
    // much of the arm was used up on the first.
    const side = (direction, position, size, usedLength) => {
      if (armLength > usedLength) {
        const solid = Math.max(0, armLength - fadeLength - usedLength);
        const gradient = `linear-gradient(${direction},${accent} 0,${accent} ${solid}px,${clear} ${armLength - usedLength}px)`;
        return `${gradient} ${position}/${size} no-repeat,`;
      }
      return '';
    };

    // Mirrored for whichever corner the badge is in.
    const top = fromCorner[0] === 't';
    const left = fromCorner[1] === 'l';
    const across = left ? 'to right' : 'to left';
    const down = top ? 'to bottom' : 'to top';

    const glowX = Math.max(20, Math.min(width, armLength) * 0.5);
    const glowY = Math.max(20, Math.min(height, armLength) * 0.5);
    const cornerGlow = `radial-gradient(${Math.round(glowX)}px ${Math.round(glowY)}px at `
      + `${left ? 'left' : 'right'} ${top ? 'top' : 'bottom'},rgba(${glow},.28),${clear})`;

    return side(across, `0 ${top ? 0 : '100%'}`, '100% 3px', 0)
      + side(down, `${left ? '100%' : 0} 0`, '3px 100%', width)
      + side(down, `${left ? 0 : '100%'} 0`, '3px 100%', 0)
      + side(across, `0 ${top ? '100%' : 0}`, '100% 3px', height)
      + cornerGlow;
  };

  const styleRing = (ring, el, fromCorner, rect = null) => {
    const elRect = el.getBoundingClientRect();
    const { width, height } = rect || elRect;
    const amount = outlineAmount / 100;
    const background = ringBackground(width, height, fromCorner, amount);

    Object.assign(ring.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '100%',
      height: '100%',
      borderRadius: 'inherit',
      pointerEvents: 'none',
      zIndex: '2147483644',
      background,
      boxShadow: `inset 0 0 36px rgba(${glow},${(0.3 * amount * amount).toFixed(3)})`,
    });

    if (rect) {
      Object.assign(ring.style, {
        left: Math.round(rect.left - elRect.left - el.clientLeft) + 'px',
        top: Math.round(rect.top - elRect.top - el.clientTop) + 'px',
        width: Math.round(width) + 'px',
        height: Math.round(height) + 'px',
        borderRadius: '8px',
      });
    }
  };

  // leaves only (text, images, icons, buttons), wrappers would add their padding
  const isContent = (el) => {
    if (el.children.length) return /^(SVG|BUTTON|PICTURE)$/i.test(el.tagName);
    return el.textContent.trim() || /^(IMG|SVG|VIDEO|CANVAS|BUTTON|PICTURE)$/i.test(el.tagName);
  };

  // What you actually see of a post: its media plus the header, caption and likes, as wide as the
  // media. Padding and OnlyFans' blurred backdrop are left out so the outline sits tight.
  const postBox = (post, media) => {
    // OnlyFans draws the line between posts with .b-post::after, above the post's bottom padding.
    // So the visible post goes from the previous post's line to its own.
    const onlyFansPost = post.querySelector('.b-post');
    if (onlyFansPost) {
      const rect = post.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(onlyFansPost).paddingBottom) || 0;
      return { left: rect.left, top: rect.top - padding, width: rect.width, height: rect.height };
    }

    const mediaRect = media.getBoundingClientRect();
    const postRect = post.getBoundingClientRect();
    let top = mediaRect.top;
    let bottom = mediaRect.bottom;

    for (const el of post.querySelectorAll('*')) {
      if (media.contains(el) || rings.get(post) === el) continue;
      if (!isContent(el)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (rect.right <= mediaRect.left || rect.left >= mediaRect.right) continue;
      if (rect.top < postRect.top - 1 || rect.bottom > postRect.bottom + 1) continue;

      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
    }

    // plus a little room around the content
    top = Math.max(postRect.top, top - 8);
    bottom = Math.min(postRect.bottom, bottom + 8);

    return { left: mediaRect.left, top, width: mediaRect.width, height: bottom - top };
  };

  // Cache ancestor scans for one pass so a feed with no post links yet is scanned only once.
  let idMemo = null;
  let videoMemo = null;

  const hasMultipleVideos = (el) => {
    if (videoMemo && videoMemo.has(el)) return videoMemo.get(el);

    let count = 0;
    for (const v of el.querySelectorAll('video')) {
      if (isMainVideo(v)) count++;
      if (count > 1) break;
    }

    const multiple = count > 1;
    if (videoMemo) videoMemo.set(el, multiple);
    return multiple;
  };

  const postIds = (el) => {
    const remembered = idMemo && idMemo.get(el);
    if (remembered) return remembered;

    const ids = new Set();
    for (const link of el.querySelectorAll('a[href]')) {
      if (link.host !== location.host) continue;

      const match = POST_LINK.exec(link.pathname);
      if (match) ids.add(match[1] || match[2]);
    }

    if (idMemo) idMemo.set(el, ids);
    return ids;
  };

  // the post around a media box: outermost ancestor with exactly one post link
  const cardOf = (mediaBox) => {
    let card = null;
    let el = mediaBox.parentElement;

    for (let depth = 0; el && el !== document.body && depth < 14; depth++) {
      const count = postIds(el).size;
      if (count > 1) break;
      if (count === 1) card = el;

      el = el.parentElement;
    }
    return card;
  };

  const styleBadge = (badge, el, kind) => {
    const rect = el.getBoundingClientRect();

    // Roughly 12% of a thumbnail's height, and 6% of a player's.
    let fontSize = Math.max(14, Math.min(34, Math.round(rect.height * 0.06)));
    if (kind === 'thumb') fontSize = Math.max(12, Math.round(rect.height * 0.12));

    const inset = kind === 'thumb' ? 6 : Math.max(10, Math.round(rect.width * 0.02));
    const atTop = corner[0] === 't';
    const atLeft = corner[1] === 'l';

    // In a player's bottom corners the badge goes above the control bar.
    const lift = !atTop && kind === 'player' ? 56 : 0;

    Object.assign(badge.style, {
      position: 'absolute',
      left: atLeft ? inset + 'px' : '',
      right: atLeft ? '' : inset + 'px',
      top: atTop ? inset + 'px' : '',
      bottom: atTop ? '' : inset + lift + 'px',
      display: 'flex',
      alignItems: 'center',
      gap: '.35em',
      boxSizing: 'border-box',
      padding: '.32em .75em .32em .55em',
      borderRadius: '999px',
      background: accent,
      boxShadow: '0 1px 6px rgba(0,0,0,.35)',
      color: '#fff',
      whiteSpace: 'nowrap',
      font: `600 ${fontSize}px system-ui,-apple-system,"Segoe UI",sans-serif`,
      pointerEvents: 'none',
      zIndex: '2147483645',
    });
  };

  // Badges and outlines are positioned inside the element they mark, so that element can't
  // stay position:static. Its old inline value is kept and put back on Quit.
  const positioned = new Map();

  const makePositioned = (el) => {
    if (getComputedStyle(el).position !== 'static') return;

    if (!positioned.has(el)) positioned.set(el, el.style.position);
    el.style.position = 'relative';
  };

  const fadeOut = (el) => {
    const fade = el.animate([{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: 200 });
    const remove = () => el.remove();
    fade.finished.then(remove, remove);
  };

  const posterBox = (card) => {
    const area = (img) => {
      const rect = img.getBoundingClientRect();
      return rect.width * rect.height;
    };

    const images = [...card.querySelectorAll('img')].filter((img) => img.getBoundingClientRect().width >= 200);
    const biggest = images.sort((a, b) => area(b) - area(a))[0];

    const maxWidth = card.getBoundingClientRect().width + 1;
    let wrapper = biggest && biggest.parentElement;
    while (wrapper && wrapper !== card && wrapper.getBoundingClientRect().width > maxWidth) {
      wrapper = wrapper.parentElement;
    }
    return wrapper;
  };

  function findPosters(add) {
    // OnlyFans only adds the <video> on play. Before that, badge the post's biggest image.
    // (posts with a player or a Fansly media box were done above)
    for (const link of document.querySelectorAll('a[href]')) {
      const match = POST_LINK.exec(link.pathname);
      const id = match && (match[1] || match[2]);
      if (!id || link.host !== location.host || !isKnown(id)) continue;

      let card = null;
      let el = link.parentElement;
      for (let depth = 0; el && el !== document.body && depth < 14; depth++) {
        if (postIds(el).size > 1) break;
        card = el;
        el = el.parentElement;
      }
      if (!card || [...card.querySelectorAll('video')].some(isMainVideo) || card.querySelector('[data-media-id]')) continue;

      const poster = posterBox(card);
      if (poster) add(poster, 'poster', card);
    }
  }

  function findThumbnails(add) {
    // thumbnail grids: Pornhub ?viewkey= and ManyVids /Video/<id> links
    for (const link of document.querySelectorAll('a[href*="viewkey="], a[href*="/Video/"]')) {
      const viewkey = new URL(link.href, location.href).searchParams.get('viewkey');
      const id = viewkey || (/\/Video\/(\d+)/.exec(link.pathname) || [])[1];

      const img = isKnown(id) && link.querySelector('img');
      if (img && img.parentElement && img.getBoundingClientRect().width >= 80) add(img.parentElement, 'thumb');
    }
  }

  const findTargets = (targets) => {
    const add = (el, kind, post, exact = false) => {
      const ringAt = outlineArea === 'post' && post ? post : el;
      targets.set(el, { kind, ringAt, exact });
    };

    // On Fansly the post element's own box is the visible post. Everywhere else
    // postBox() has to measure it.
    const addPlayer = (el) => {
      const fanslyPost = el.closest('.feed-item-content') || el.closest('app-post');
      add(el, 'player', fanslyPost || cardOf(el), !!fanslyPost);
    };

    // Fansly attachments. The <video> is hidden until play, so the media box gets the badge
    for (const el of document.querySelectorAll('[data-media-id]')) {
      const candidate = el.querySelector('video');
      if (!candidate || (video && el.contains(video)) || el.getBoundingClientRect().width < 120) continue;
      if (!isKnown(el.getAttribute('data-media-id')) && !isKnown(idsOf(candidate).postId)) continue;

      addPlayer(el);
    }

    for (const candidate of document.querySelectorAll('video')) {
      if (candidate === video || !isMainVideo(candidate) || candidate.closest('[data-media-id]')) continue;

      const { mediaId, postId } = idsOf(candidate);
      if (isKnown(mediaId) || isKnown(postId)) addPlayer(playerBox(candidate));
    }

    findPosters(add);
    findThumbnails(add);
  };

  function removeStaleMarks(marks, targets) {
    for (const [el, mark] of marks) {
      if (targets.has(el)) continue;
      marks.delete(el);
      fadeOut(mark);
    }
  }

  function createRing(el) {
    makePositioned(el);
    const ring = document.createElement('div');
    ring.setAttribute('aria-hidden', 'true');
    el.append(ring);
    rings.set(el, ring);

    // fade in, pulse a couple of times, then hold
    ring.animate(
      [{ opacity: 0 }, { opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }],
      { duration: 3000, easing: 'ease-in-out' },
    );
    return ring;
  }

  function createBadge(el) {
    makePositioned(el);
    const badge = document.createElement('div');
    badge.innerHTML = WAVE_ICON + '<span>Sync</span>';
    badge.setAttribute('aria-hidden', 'true');
    el.append(badge);
    badges.set(el, badge);

    badge.animate(
      [{ opacity: 0, transform: 'scale(.85)' }, { opacity: 1, transform: 'none' }],
      { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1.2)' },
    );
    return badge;
  }

  const drawBadges = (targets) => {
    const ringTargets = new Set();
    const mediaOfPost = new Map();
    const exactPosts = new Set();

    for (const [el, target] of targets) {
      if (outlineAmount > 0) ringTargets.add(target.ringAt);
      if (target.ringAt === el) continue;

      if (target.exact) exactPosts.add(target.ringAt);
      else mediaOfPost.set(target.ringAt, el);
    }

    removeStaleMarks(badges, targets);
    removeStaleMarks(rings, ringTargets);

    for (const el of ringTargets) {
      const ring = rings.get(el) || createRing(el);
      // An outline around a whole post always starts top left.
      if (mediaOfPost.has(el)) styleRing(ring, el, 'tl', postBox(el, mediaOfPost.get(el)));
      else styleRing(ring, el, exactPosts.has(el) ? 'tl' : corner);
    }

    for (const [el, { kind }] of targets) {
      const badge = badges.get(el) || createBadge(el);
      styleBadge(badge, el, kind);
    }
  };

  const mark = () => {
    const targets = new Map();

    if (badgeOn) {
      idMemo = new Map();
      videoMemo = new Map();
      try {
        findTargets(targets);
      } finally {
        idMemo = null;
        videoMemo = null;
      }
    }

    drawBadges(targets);
  };

  // Fansly's viewer has its own close and menu buttons in that corner.
  // Slide left past whatever button sits under the pill.
  const dodge = () => {
    if (!inPlayer()) return;

    const boxRect = box.getBoundingClientRect();
    let right = 6;

    for (let attempt = 0; attempt < 4; attempt++) {
      const x = boxRect.right - right - 12;
      const underPill = [
        ...document.elementsFromPoint(x, boxRect.top + 14),
        ...document.elementsFromPoint(x, boxRect.top + 26),
      ];

      const button = underPill
        .map((el) => el.closest('button,[role="button"],a,svg'))
        .find((el) => el && !frame.contains(el));
      if (!button) break;

      right = Math.max(right, Math.round(boxRect.right - button.getBoundingClientRect().left + 6));
    }

    inset = right;
    frame.style.right = right + 'px';
    placeFrame();
  };

  // Seek bar preview: the script drawn above the bar while you hover it, coloured by speed
  // (grey when barely moving, then blue, green, yellow, red). "Around" shows 15 s either side
  // of the pointer in a popup, "Whole" is the full script along the bar.
  //
  // heat is the script as one flat list: time in ms, position, time, position and so on.
  let heat = null;
  let preview = 'whole';

  const strip = document.createElement('canvas');
  strip.setAttribute('aria-hidden', 'true');

  let seekBarEl = null;
  let seekBarCheckedAt = 0;

  // Players name their seek bar all sorts of things. Take the widest thin element in the
  // lower half of the player that sounds like one, and look again once a second at most.
  const seekBar = () => {
    if (Date.now() - seekBarCheckedAt < 1000 && seekBarEl && seekBarEl.isConnected) return seekBarEl;

    seekBarCheckedAt = Date.now();
    seekBarEl = null;
    if (!box) return null;

    const boxRect = box.getBoundingClientRect();
    const candidates = box.querySelectorAll(
      '.vjs-progress-holder, [class*="progress" i], [class*="seek" i], [class*="timeline" i], input[type=range]',
    );
    let widest = 0;

    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      const barShaped = rect.width > boxRect.width * 0.4 && rect.height < 40;
      const inLowerHalf = rect.top > boxRect.top + boxRect.height / 2 && rect.bottom <= boxRect.bottom + 1;

      if (barShaped && inLowerHalf && rect.width > widest) {
        widest = rect.width;
        seekBarEl = el;
      }
    }
    return seekBarEl;
  };

  const speedColor = (speed) => {
    if (speed < 15) return 'rgba(150,150,160,.6)';
    return `hsl(${Math.max(0, 225 - speed * 0.5)},92%,55%)`;
  };

  // index of the last action at or before a time
  const before = (time) => {
    let low = 0;
    let high = heat.length / 2 - 1;

    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (heat[2 * middle] <= time) low = middle;
      else high = middle - 1;
    }
    return low;
  };

  const speedAt = (i) => {
    if (i + 1 >= heat.length / 2) return 0;

    const travel = Math.abs(heat[2 * i + 3] - heat[2 * i + 1]);
    const duration = heat[2 * i + 2] - heat[2 * i];
    return duration > 0 ? travel / (duration / 1000) : 0;
  };

  const drawWaves = (ctx, width, height, start, end, pointerTime) => {
    const x = (time) => ((time - start) / (end - start)) * width;
    const y = (pos) => 3 + (1 - pos / 100) * (height - 6);
    const count = heat.length / 2;

    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';

    for (let i = Math.max(0, before(start)); i + 1 < count && heat[2 * i] < end; i++) {
      ctx.strokeStyle = speedColor(speedAt(i));
      ctx.beginPath();
      ctx.moveTo(x(heat[2 * i]), y(heat[2 * i + 1]));
      ctx.lineTo(x(heat[2 * i + 2]), y(heat[2 * i + 3]));
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(Math.round(x(pointerTime)) - 1, 0, 2, height);
  };

  // Whole video in one strip. Each pixel column shows how far the stroke goes in that
  // slice of time, coloured by how fast it moves.
  const drawWhole = (ctx, width, height, duration) => {
    const count = heat.length / 2;
    const lastTime = heat[2 * count - 2];

    for (let x = 0; x < width; x++) {
      const start = (x / width) * duration;
      const end = ((x + 1) / width) * duration;
      if (start >= lastTime) break;

      let low = 100;
      let high = 0;
      let distance = 0;

      for (let i = before(start); i + 1 < count && heat[2 * i] < end; i++) {
        const fromTime = heat[2 * i];
        const fromPos = heat[2 * i + 1];
        const toTime = heat[2 * i + 2];
        const toPos = heat[2 * i + 3];

        const sliceStart = Math.max(start, fromTime);
        const sliceEnd = Math.min(end, toTime);
        if (sliceEnd <= sliceStart || toTime <= fromTime) continue;

        const posAt = (t) => fromPos + (toPos - fromPos) * ((t - fromTime) / (toTime - fromTime));
        const a = posAt(sliceStart);
        const b = posAt(sliceEnd);
        low = Math.min(low, a, b);
        high = Math.max(high, a, b);
        distance += Math.abs(b - a);
      }
      if (high < low) continue;

      ctx.fillStyle = speedColor(distance / ((end - start) / 1000));
      const top = 1 + (1 - high / 100) * (height - 2);
      const bottom = 1 + (1 - low / 100) * (height - 2);
      ctx.fillRect(x, top, 1, Math.max(1.5, bottom - top));
    }
  };

  function nearbySeekBar(pointerX, pointerY) {
    const hasDuration = video && Number.isFinite(video.duration) && video.duration > 0;
    const bar = preview !== 'off' && heat && box && hasDuration && seekBar();
    const barRect = bar && bar.getBoundingClientRect();

    const nearBar = barRect
      && pointerX >= barRect.left
      && pointerX <= barRect.right
      && pointerY >= barRect.top - 24
      && pointerY <= barRect.bottom + 16;
    return nearBar ? barRect : null;
  }

  function drawStrip(around, width, height, duration, pointerTime) {
    // only redraw when something changed
    const key = around ? `a:${width}:${Math.round(pointerTime / 50)}` : `w:${width}:${duration}`;
    if (strip.dataset.key === key) return;
    strip.dataset.key = key;

    const scale = devicePixelRatio || 1;
    strip.width = Math.round(width * scale);
    strip.height = Math.round(height * scale);

    const ctx = strip.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (around) drawWaves(ctx, width, height, pointerTime - 15000, pointerTime + 15000, pointerTime);
    else drawWhole(ctx, width, height, duration);
  }

  const showStrip = (pointerX, pointerY) => {
    const barRect = nearbySeekBar(pointerX, pointerY);
    if (!barRect) {
      strip.style.opacity = '0';
      return;
    }

    const boxRect = box.getBoundingClientRect();
    const duration = video.duration * 1000;
    const around = preview === 'around';

    const width = around ? Math.min(280, Math.round(boxRect.width - 16)) : Math.round(barRect.width);
    const height = around ? 54 : 18;
    const pointerTime = Math.max(0, Math.min(1, (pointerX - barRect.left) / barRect.width)) * duration;

    drawStrip(around, width, height, duration, pointerTime);
    if (strip.parentNode !== box) box.append(strip);

    let left = barRect.left - boxRect.left;
    if (around) left = Math.max(8, Math.min(boxRect.width - width - 8, pointerX - boxRect.left - width / 2));
    const top = barRect.top - boxRect.top - height;

    Object.assign(strip.style, {
      position: 'absolute',
      left: Math.round(left) + 'px',
      top: `calc(${Math.round(top)}px - ${around ? 1.25 : .75}em)`,
      width: width + 'px',
      height: height + 'px',
      borderRadius: '6px',
      background: 'rgba(14,14,16,.82)',
      boxShadow: '0 0 0 1px rgba(255,255,255,.12),0 2px 8px rgba(0,0,0,.4)',
      pointerEvents: 'none',
      zIndex: '2147483645',
      opacity: '1',
      transition: 'opacity .15s',
    });
  };

  const onPointerMove = (e) => {
    if (box && box.contains(e.target)) showStrip(e.clientX, e.clientY);
    else strip.style.opacity = '0';
  };

  document.addEventListener('pointermove', onPointerMove, capture);

  // The pill hides after 2.5 s without the pointer moving over the player (in fullscreen also
  // while paused). video.js has an idle class for that. Elsewhere we time it ourselves,
  // Fansly's overlay swallows the mouse moves.
  const pointerIdle = () => {
    const player = video && video.closest('.video-js');
    if (player && /\bvjs-user-(in)?active\b/.test(player.className)) {
      return player.classList.contains('vjs-user-inactive');
    }
    return Date.now() - lastMove > 2500;
  };

  const showOrHidePill = (fullscreen) => {
    const inFullscreen = fullscreen && fullscreen.contains(video);
    const idle = video && (!video.paused || inFullscreen) && pointerIdle();

    // there's no hover on touch, so it stays
    const hide = !touch && idle && !panelHovered && !panelOpen;

    if (pillShown && hide) {
      pillShown = false;
    } else if (!pillShown && !hide) {
      pillShown = true;
      if (panelReady && frame.contentWindow) frame.contentWindow.postMessage({ type: 'shown' }, PANEL_ORIGIN);
    }

    // Invisible until the panel has loaded, which also makes it fade in after every move.
    frame.style.opacity = hide || !panelReady ? '0' : '1';
    frame.style.pointerEvents = hide ? 'none' : 'auto';
  };

  let ticks = 0;

  const tick = setInterval(() => {
    if (video && !video.isConnected) unmount();

    // The site re-rendered and threw the frame out (navigation inside a single-page app).
    if (!frame.isConnected) reattach();

    // follow the video into fullscreen, and into viewers that move it (Fansly)
    const fullscreen = document.fullscreenElement;
    if (video) {
      if (fullscreen && fullscreen !== video && fullscreen.contains(video) && !fullscreen.contains(frame)) {
        mount(video, fullscreen);
      } else if (!fullscreen && box && !box.contains(video)) {
        mount(video);
      }
    }

    showOrHidePill(fullscreen);
    send();
    placeTouch();
    dodge();

    // New posts keep loading while you scroll, so look for them once a second.
    if (known.size) {
      ticks++;
      if (ticks % 4 === 0) mark();
    }
  }, 250);

  function teardown() {
    if (signal.aborted) return;
    lifetime.abort();
    clearInterval(tick);
    unmount();

    frame.remove();
    strip.remove();
    for (const badge of badges.values()) badge.remove();
    for (const ring of rings.values()) ring.remove();

    for (const [el, position] of positioned) {
      el.style.position = position;
    }

    badges.clear();
    rings.clear();
    positioned.clear();
    known = new Set();
    cues = null;
    playerCredits.setEntries(null);
    heat = null;
    seekBarEl = null;
    clicked = null;
    viewed = null;
    idCache = null;

    delete window.__jgSync;
  }

  // the site replaced the part of the page the panel was in, put it back
  function reattach() {
    const v = video && video.isConnected ? video : playingVideo();
    if (v) {
      mount(v);
      return;
    }

    unmount();
    moveTo(document.body);

    floatingTop = floatTop();
    frame.removeAttribute('popover');
    frame.style.position = 'fixed';
    frame.style.top = touch ? 'auto' : floatingTop + 'px';
    frame.style.right = '6px';
    frame.style.left = '';
    glide();
  }

  window.__jgSync = {
    show() {
      if (signal.aborted) return;
      frame.style.display = '';
      if (!frame.isConnected) reattach();
    },

    // stop() is for the player on johnnyguides.com, which calls it when you leave the watch page
    stop: teardown,
  };

  const playing = playingVideo();
  if (playing) mount(playing);
  else document.body.appendChild(frame);
})();
