(async () => {
  EN = await (await fetch('/i18n/en.json')).json();
  S = FA ? (faStrings = await (await fetch('/i18n/fa.json')).json()) : EN;
  try {
    [
      settings,
      samples,
      goalData,
      { styles: chatStyles, fonts: chatFonts, exclusive: chatExclusive },
      chatStatus,
      home,
      hist.list,
      twitch,
      kick,
      privacy,
      changelog,
      viewerData,
    ] = await Promise.all([
      api('GET', '/api/settings'),
      api('GET', '/api/samples'),
      api('GET', '/api/goals'),
      api('GET', '/api/chat/styles'),
      api('GET', '/api/chat/status'),
      api('GET', '/api/home'),
      api('GET', '/api/history'),
      api('GET', '/api/twitch'),
      api('GET', '/api/kick'),
      fetch('/i18n/privacy.json').then((r) => r.json()),
      fetch('/i18n/changelog.json')
        .then((r) => r.json())
        .then((l) => l.filter((c) => c.version !== 'unreleased')),
      api('GET', '/api/viewers'),
    ]);
  } catch (err) {
    return toast(err.message, true);
  }
  build();
  const v = location.hash.slice(1); // a page in the address (/#connections: back from Kick's login)
  if (v) history.replaceState(null, '', location.pathname);
  select($$('.nav-item').some((b) => b.dataset.view === v) ? v : 'home');
  if (settings.lang !== S.lang && !OWN_LANG) await useLang(settings.lang); // this browser kept another language: the app's (help.js)
  if (POP) return; // a pop-out: no update note, tour or Privacy Policy of its own (the panel has them)
  followUpdates();
  // The welcome tour: the first run. Else a newer Privacy Policy than the one accepted (also for those who had the tour
  // before there was one).
  if (!settings.welcomed) openTour();
  else if (mustAccept()) showPrivacy(S.lang, true);
  kickAgainReady = true;
  renderKickAgain();
})();
