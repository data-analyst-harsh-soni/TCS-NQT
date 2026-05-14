// Auth + cloud-sync bridge for TCS NQT Quiz
(async function(){
  // Wait for supabase client (loaded via module script in HTML)
  if(!window.supabaseClient){
    await new Promise(r => window.addEventListener('supabase-ready', r, {once:true}));
  }
  const sb = window.supabaseClient;

  const overlay = document.getElementById('auth-overlay');
  const indicator = document.getElementById('cloud-indicator');
  const showOverlay = ()=> overlay.style.display = 'flex';
  const hideOverlay = ()=> overlay.style.display = 'none';
  const msg = (t, cls='') => {
    const el = document.getElementById('auth-msg');
    el.textContent = t || '';
    el.className = 'auth-msg ' + cls;
  };

  function setIndicator(cls, txt){
    indicator.className = 'cloud-indicator show ' + cls;
    indicator.textContent = txt;
    clearTimeout(indicator._t);
    indicator._t = setTimeout(()=> indicator.className = 'cloud-indicator', 2500);
  }

  // Pull cloud progress -> localStorage (BEFORE quiz.js runs)
  async function pullCloud(uid){
    try{
      const { data, error } = await sb.from('quiz_progress').select('data').eq('user_id', uid).maybeSingle();
      if(error){ console.warn('pull error', error); return; }
      if(data && data.data && typeof data.data === 'object'){
        Object.entries(data.data).forEach(([k,v]) => {
          try{ localStorage.setItem('tcs_'+k, JSON.stringify(v)); }catch(e){}
        });
      }
    }catch(e){ console.warn('pull failed', e); }
  }

  // Push localStorage -> cloud (debounced)
  let pushTimer;
  async function pushCloudNow(){
    const { data: { session } } = await sb.auth.getSession();
    if(!session) return;
    const keys = ['xp','streak','bookmarks','fbookmarks','notes','heat','theme','achievements'];
    const data = {};
    keys.forEach(k => {
      const v = localStorage.getItem('tcs_'+k);
      if(v !== null){ try{ data[k] = JSON.parse(v); }catch(e){} }
    });
    setIndicator('saving','☁ Saving...');
    const { error } = await sb.from('quiz_progress').upsert({
      user_id: session.user.id,
      data,
      updated_at: new Date().toISOString()
    });
    if(error){ setIndicator('','⚠ Sync failed'); console.warn(error); }
    else setIndicator('saved','☁ Saved');
  }
  window.__pushCloud = ()=>{
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushCloudNow, 800);
  };

  // Inject quiz.js AFTER cloud data is in localStorage
  function loadQuizApp(){
    return new Promise(resolve => {
      if(window.__quizLoaded){ resolve(); return; }
      window.__quizLoaded = true;
      const s = document.createElement('script');
      s.src = '/quiz.js';
      s.onload = () => {
        // Wrap saveAll to also sync to cloud
        if(typeof window.saveAll === 'function'){
          const orig = window.saveAll;
          window.saveAll = function(){
            orig.apply(this, arguments);
            window.__pushCloud();
          };
        }
        // Wrap LS.set as a safety net
        if(window.LS && typeof window.LS.set === 'function'){
          const origSet = window.LS.set.bind(window.LS);
          window.LS.set = function(k,v){
            origSet(k,v);
            window.__pushCloud();
          };
        }
        resolve();
      };
      s.onerror = ()=>{ console.error('quiz.js failed'); resolve(); };
      document.body.appendChild(s);
    });
  }

  function showUserChip(user){
    const lbl = user.email || user.phone || (user.user_metadata && user.user_metadata.full_name) || 'User';
    let chip = document.getElementById('user-chip');
    if(!chip){
      chip = document.createElement('div');
      chip.id = 'user-chip';
      chip.className = 'user-chip';
      chip.style.cssText = 'position:fixed;top:14px;right:14px;z-index:50';
      document.body.appendChild(chip);
    }
    chip.innerHTML = '<span class="uc-dot"></span><span style="max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'
      + lbl.replace(/[<>&]/g, c=>({"<":"&lt;",">":"&gt;","&":"&amp;"}[c]))
      + '</span><span class="uc-out" id="logout-btn">Logout</span>';
    document.getElementById('logout-btn').onclick = async ()=>{
      await sb.auth.signOut();
      location.reload();
    };
  }

  async function onSignedIn(session){
    hideOverlay();
    await pullCloud(session.user.id);
    showUserChip(session.user);
    await loadQuizApp();
    setIndicator('saved','☁ Synced');
  }

  // ===== Auth UI handlers =====
  let mode = 'signin';
  document.querySelectorAll('.auth-tab').forEach(t=>{
    t.onclick = ()=>{
      mode = t.dataset.mode;
      document.querySelectorAll('.auth-tab').forEach(x=> x.classList.toggle('active', x===t));
      document.getElementById('auth-submit').textContent = mode==='signup' ? 'Create account' : 'Login';
      msg('');
    };
  });

  document.getElementById('auth-submit').onclick = async ()=>{
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    if(!email || !password){ msg('Email aur password dono daalein','err'); return; }
    if(password.length < 6){ msg('Password kam se kam 6 chars','err'); return; }
    msg('Please wait...');
    let res;
    if(mode==='signup'){
      res = await sb.auth.signUp({
        email, password,
        options: { emailRedirectTo: window.location.origin + '/quiz.html' }
      });
    } else {
      res = await sb.auth.signInWithPassword({ email, password });
    }
    if(res.error){ msg(res.error.message, 'err'); return; }
    if(res.data.session){
      msg('Logged in!', 'ok');
      onSignedIn(res.data.session);
    } else {
      msg('Account banaya — ab Login tab se login karein', 'ok');
    }
  };

  document.getElementById('auth-google').onclick = ()=>{
    // Google OAuth broker (/~oauth/initiate) only works on the Lovable domain.
    // When opened locally (file://) or any other host, redirect users there.
    const host = window.location.hostname;
    const isLovable = host.endsWith('.lovable.app') || host.endsWith('.lovable.dev');
    if(!isLovable){
      msg('Google login sirf published/preview URL pe chalega. Email se login karein, ya app ko Lovable URL se kholein.','err');
      return;
    }
    msg('Redirecting to Google...');
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem('oauth_state', state);
    const params = new URLSearchParams({
      provider: 'google',
      redirect_uri: window.location.origin + '/quiz.html',
      state
    });
    window.location.href = '/~oauth/initiate?' + params.toString();
  };

  // Handle OAuth redirect-back: tokens in URL hash
  async function handleOAuthCallback(){
    if(!location.hash || location.hash.length < 5) return false;
    const h = new URLSearchParams(location.hash.slice(1));
    const at = h.get('access_token'), rt = h.get('refresh_token');
    if(at && rt){
      const { data, error } = await sb.auth.setSession({ access_token: at, refresh_token: rt });
      history.replaceState(null,'',location.pathname);
      if(!error && data.session){
        await onSignedIn(data.session);
        return true;
      }
    }
    return false;
  }

  // ===== INIT =====
  const handled = await handleOAuthCallback();
  if(!handled){
    const { data: { session } } = await sb.auth.getSession();
    if(session) await onSignedIn(session);
    else showOverlay();
  }

  sb.auth.onAuthStateChange((event, sess)=>{
    if(event === 'SIGNED_OUT') location.reload();
  });
})();
