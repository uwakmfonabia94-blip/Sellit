/* ============================================================
   SellIt – app.js  |  Supabase + Image Compression + PWA
   ============================================================
   SETUP: Replace the two constants below with your Supabase
   project credentials (Settings → API in your Supabase dashboard)
   ============================================================ */

const SUPABASE_URL  = 'https://fcyqtrdjxakzcjbvyscz.supabase.co';  // e.g. https://xyzabc.supabase.co
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZjeXF0cmRqeGFremNqYnZ5c2N6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzEyNTgyNjksImV4cCI6MjA4NjgzNDI2OX0.ajs65_8zsOpB9A9-4ITHc6PRUFFK2uqDUL_y8sryPkg';     // your anon/public key

/* ── Supabase Client ─────────────────────────────────────────── */
const { createClient } = supabase;
const db = createClient(SUPABASE_URL, SUPABASE_ANON);

/* ── App State ───────────────────────────────────────────────── */
const State = {
  user:         null,
  profile:      null,
  products:     [],
  guides:       [],
  activeCategory: 'all',
  searchQuery:  '',
  page:         0,
  pageSize:     12,
  hasMore:      true,
  loading:      false,
  sellerMode:   false,
};

/* ============================================================
   PWA – SERVICE WORKER REGISTRATION
   ============================================================ */
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;

  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    console.log('[PWA] SW registered:', reg.scope);

    // ── Detect a new SW waiting to activate ──────────────────
    // Case A: a waiting worker already existed when we registered
    // (e.g. user had the tab open during a deploy).
    if (reg.waiting) {
      showUpdateToast();
    }

    // Case B: a new SW finishes installing while the page is open.
    reg.addEventListener('updatefound', () => {
      const incoming = reg.installing;
      if (!incoming) return;

      incoming.addEventListener('statechange', () => {
        // 'installed' + an active controller = update ready to swap.
        if (incoming.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdateToast();
        }
      });
    });

    // ── Listen for SW_UPDATED message from the new SW itself ──
    // sw.js posts this message in its activate handler after it
    // calls clients.claim(), so every open tab gets notified.
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'SW_UPDATED') {
        console.log('[PWA] SW activated:', event.data.version);
        // Only show the refresh toast if we didn't show it already
        // via the updatefound path above (avoid double toasts).
        if (!document.getElementById('sw-update-toast')) {
          showUpdateToast();
        }
      }
    });

  } catch (err) {
    console.warn('[PWA] SW registration failed:', err);
  }
}

// Renders a persistent "New version available" toast with a
// Refresh button. Uses a unique element id to prevent duplicates.
function showUpdateToast() {
  if (document.getElementById('sw-update-toast')) return; // already shown

  const container = document.getElementById('toast-container');
  if (!container) return;

  const el = document.createElement('div');
  el.id        = 'sw-update-toast';
  el.className = 'toast toast-info';
  el.style.cssText = 'min-width:280px;cursor:default';
  el.innerHTML = `
    <span class="toast-icon">
      <i data-lucide="refresh-cw" style="width:16px;height:16px"></i>
    </span>
    <span style="flex:1">New version available</span>
    <button
      onclick="window.location.reload()"
      style="padding:4px 10px;background:var(--primary);color:#fff;
             border:none;border-radius:6px;font-size:0.8rem;
             font-weight:600;cursor:pointer;white-space:nowrap;flex-shrink:0">
      Refresh
    </button>
  `;

  container.appendChild(el);
  if (typeof lucide !== 'undefined') lucide.createIcons();
  // This toast stays until the user clicks Refresh — no auto-dismiss.
}

/* ── PWA Install Prompt ──────────────────────────────────────── */
let deferredInstallPrompt = null;

// beforeinstallprompt fires when the browser decides the PWA
// criteria are met. We suppress the default mini-infobar and
// show our own prompt after 8 s so it doesn't interrupt loading.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  setTimeout(showInstallPrompt, 8000);
});

function showInstallPrompt() {
  const el = document.getElementById('install-prompt');
  if (el && deferredInstallPrompt) el.classList.add('visible');
}

async function handleInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  if (outcome === 'accepted') toast('App installed!', 'success');
  deferredInstallPrompt = null;
  document.getElementById('install-prompt')?.classList.remove('visible');
}

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('install-prompt')?.classList.remove('visible');
  toast('SellIt has been installed!', 'success');
});

/* ============================================================
   NETWORK STATUS
   ============================================================ */
function updateNetworkStatus() {
  const bar = document.getElementById('offline-bar');
  if (!bar) return;
  if (navigator.onLine) {
    bar.classList.remove('visible');
  } else {
    bar.classList.add('visible');
  }
}

window.addEventListener('online',  updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);

/* ============================================================
   IMAGE COMPRESSION  (client-side, <200 KB target)
   ============================================================ */
async function compressImage(file, maxKB = 200) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('File is not an image'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Failed to load image'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_DIM = 1024; // max dimension in px

        let { width, height } = img;

        // Resize proportionally
        if (width > MAX_DIM || height > MAX_DIM) {
          if (width >= height) {
            height = Math.round((height / width) * MAX_DIM);
            width  = MAX_DIM;
          } else {
            width  = Math.round((width / height) * MAX_DIM);
            height = MAX_DIM;
          }
        }

        canvas.width  = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        // Iteratively reduce quality until size target met
        const MAX_BYTES = maxKB * 1024;
        let quality = 0.85;

        function tryCompress() {
          canvas.toBlob(
            (blob) => {
              if (!blob) { reject(new Error('Canvas toBlob failed')); return; }
              if (blob.size <= MAX_BYTES || quality <= 0.1) {
                resolve(blob);
              } else {
                quality -= 0.08;
                tryCompress();
              }
            },
            'image/jpeg',
            quality
          );
        }

        tryCompress();
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/* Animate compression progress bar */
function animateProgressBar(barEl, from = 0, to = 100, ms = 600) {
  const start = performance.now();
  function step(now) {
    const p = Math.min((now - start) / ms, 1);
    barEl.style.width = (from + (to - from) * p) + '%';
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* ============================================================
   SUPABASE HELPERS
   ============================================================ */

/* ── Auth ────────────────────────────────────────────────────── */
async function signUp(email, password, username) {
  // Store username in auth metadata so the DB trigger can use it
  // when it auto-creates the profiles row.
  const { data, error } = await db.auth.signUp({
    email,
    password,
    options: { data: { username: username || email.split('@')[0] } },
  });
  if (error) throw error;

  // Do NOT manually insert into profiles here.
  // The DB trigger (handle_new_user) does this automatically and
  // avoids the race condition / duplicate-key error that happened
  // when both this code and the trigger tried to insert the same id.
  return data;
}

async function signIn(email, password) {
  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

async function signOut() {
  await db.auth.signOut();
  State.user    = null;
  State.profile = null;
  State.sellerMode = false;
  renderNav();
  toast('Signed out successfully', 'info');
}

// ── fetchOrCreateProfile ──────────────────────────────────────
// Uses .maybeSingle() instead of .single() so Supabase returns
// null (not a 406 / PGRST116 error) when the row doesn't exist
// yet.  If null, we upsert a safe default row and return it.
// This covers three real-world cases:
//   1. Normal login  → row exists, return it.
//   2. Email-confirm redirect → row was created by the DB trigger,
//      return it.
//   3. Trigger missed / manual signup → row absent, create it now.
async function fetchOrCreateProfile(user) {
  // Step 1 – try to read the existing row
  const { data, error } = await db
    .from('profiles')
    .select('id, username, is_seller, is_verified, avatar_url, whatsapp')
    .eq('id', user.id)
    .maybeSingle();          // returns null instead of PGRST116

  if (error) {
    console.error('[fetchOrCreateProfile] select error →',
      error.code, error.message, error.hint);
    throw error;
  }

  // Step 2 – row exists, done
  if (data) return data;

  // Step 3 – row missing: build a default and upsert it
  console.warn('[fetchOrCreateProfile] No profile row found for',
    user.id, '— creating default now.');

  const defaultUsername = (user.email || '').split('@')[0] || 'user';
  const defaultProfile  = {
    id:          user.id,
    username:    defaultUsername,
    is_seller:   false,
    is_verified: false,
    avatar_url:  null,
    whatsapp:    null,
  };

  const { data: created, error: insertErr } = await db
    .from('profiles')
    .upsert(defaultProfile, { onConflict: 'id' })   // safe if trigger already ran
    .select('id, username, is_seller, is_verified, avatar_url, whatsapp')
    .single();

  if (insertErr) {
    console.error('[fetchOrCreateProfile] upsert error →',
      insertErr.code, insertErr.message, insertErr.hint);
    throw insertErr;
  }

  return created;
}

async function updateProfile(userId, updates) {
  const { error } = await db.from('profiles').update(updates).eq('id', userId);
  if (error) throw error;
}

/* ── Products ────────────────────────────────────────────────── */
async function fetchProducts(reset = false) {
  if (State.loading) return;
  if (reset) {
    State.page     = 0;
    State.hasMore  = true;
    State.products = [];
  }
  if (!State.hasMore) return;

  State.loading = true;
  showSkeletons();

  try {
    // Single-line select — avoids whitespace issues in Supabase query parser.
    // Join syntax: profiles:seller_id(col1, col2, col3)
    let query = db
      .from('products')
      .select('*, profiles:seller_id(username, is_verified, avatar_url)')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .range(State.page * State.pageSize, (State.page + 1) * State.pageSize - 1);

    if (State.activeCategory !== 'all') {
      query = query.eq('category', State.activeCategory);
    }

    if (State.searchQuery.trim()) {
      query = query.ilike('name', `%${State.searchQuery.trim()}%`);
    }

    const { data, error } = await query;

    if (error) {
      // Surface the full Supabase error so it's visible in DevTools
      console.error('[fetchProducts] Supabase error →', error.code, error.message, error.details, error.hint);
      throw error;
    }

    State.hasMore  = data.length === State.pageSize;
    State.page++;
    State.products = reset ? data : [...State.products, ...data];

    renderProducts();
    updateLoadMoreBtn();
  } catch (err) {
    console.error('[fetchProducts] caught:', err);
    toast('Failed to load products – check console for details', 'error');
  } finally {
    State.loading = false;
  }
}

async function fetchGuides() {
  try {
    // Explicit column list — matches schema exactly (id, title, content, author, category, image_url, created_at)
    const { data, error } = await db
      .from('guides')
      .select('id, title, content, author, category, image_url, created_at')
      .order('created_at', { ascending: false })
      .limit(6);

    if (error) {
      console.error('[fetchGuides] Supabase error →', error.code, error.message, error.details, error.hint);
      throw error;
    }

    // Treat empty array as valid (no guides posted yet) – only use fallback on hard error
    State.guides = data || [];
    renderGuides();
  } catch (err) {
    console.error('[fetchGuides] caught:', err);
    // Fallback keeps the page functional even when the guides table is unreachable
    State.guides = getFallbackGuides();
    renderGuides();
  }
}

async function createProduct(formData, imageFile) {
  if (!State.user) throw new Error('Not authenticated');

  let imageUrl = null;

  // Upload compressed image
  if (imageFile) {
    const progressBar = document.getElementById('compress-bar');
    if (progressBar) animateProgressBar(progressBar, 0, 60, 800);

    const compressed = await compressImage(imageFile);

    if (progressBar) animateProgressBar(progressBar, 60, 90, 400);

    const ext  = 'jpg';
    const path = `products/${State.user.id}/${Date.now()}.${ext}`;

    const { error: upErr } = await db.storage
      .from('product-images')
      .upload(path, compressed, { contentType: 'image/jpeg', upsert: false });

    if (upErr) throw upErr;

    const { data: urlData } = db.storage.from('product-images').getPublicUrl(path);
    imageUrl = urlData.publicUrl;

    if (progressBar) animateProgressBar(progressBar, 90, 100, 200);
  }

  const { data, error } = await db.from('products').insert({
    seller_id:    State.user.id,
    name:         formData.name,
    price:        parseFloat(formData.price),
    category:     formData.category,
    description:  formData.description,
    whatsapp_link: formData.whatsapp,
    image_url:    imageUrl,
    is_active:    true,
  }).select().single();

  if (error) throw error;
  return data;
}

async function deleteProduct(productId) {
  const { error } = await db
    .from('products')
    .update({ is_active: false })
    .eq('id', productId)
    .eq('seller_id', State.user.id);
  if (error) throw error;
}

async function fetchMyListings() {
  if (!State.user) return [];
  const { data, error } = await db
    .from('products')
    .select('*')
    .eq('seller_id', State.user.id)
    .eq('is_active', true)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

async function fetchStats() {
  if (!State.user) return { products: 0, views: 0 };
  const { count } = await db
    .from('products')
    .select('id', { count: 'exact', head: true })
    .eq('seller_id', State.user.id)
    .eq('is_active', true);
  return { products: count || 0 };
}

/* ============================================================
   RENDER FUNCTIONS
   ============================================================ */

/* ── Nav ─────────────────────────────────────────────────────── */
function renderNav() {
  const authZone = document.getElementById('nav-auth-zone');
  if (!authZone) return;

  if (State.user && State.profile) {
    const initial = (State.profile.username || 'U')[0].toUpperCase();
    authZone.innerHTML = `
      <button class="nav-btn nav-btn-primary" onclick="openModal('post-product')" id="post-btn" ${!State.sellerMode ? 'style="display:none"' : ''}>
        <i data-lucide="plus" style="width:15px;height:15px"></i> Post
      </button>
      <button class="nav-btn nav-btn-ghost" onclick="openModal('dashboard')">
        <i data-lucide="layout-dashboard" style="width:15px;height:15px"></i>
        <span class="hide-sm">Dashboard</span>
      </button>
      <div class="nav-avatar" onclick="openModal('dashboard')" title="${State.profile.username}">
        ${State.profile.avatar_url
          ? `<img src="${State.profile.avatar_url}" alt="${State.profile.username}" loading="lazy">`
          : initial}
      </div>
      <button class="nav-btn nav-btn-ghost" onclick="signOut()">
        <i data-lucide="log-out" style="width:15px;height:15px"></i>
      </button>
    `;
  } else {
    authZone.innerHTML = `
      <button class="nav-btn nav-btn-ghost" onclick="openModal('auth'); setAuthTab('login')">Sign In</button>
      <button class="nav-btn nav-btn-primary" onclick="openModal('auth'); setAuthTab('register')">
        <i data-lucide="user-plus" style="width:15px;height:15px"></i> Join Free
      </button>
    `;
  }

  lucide.createIcons();
}

/* ── Products ────────────────────────────────────────────────── */
function renderProducts() {
  const grid = document.getElementById('products-grid');
  if (!grid) return;

  if (State.products.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <i data-lucide="package-open" style="width:40px;height:40px;opacity:0.3"></i>
        <h3>No products found</h3>
        <p>Try a different category or search term</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  grid.innerHTML = State.products.map((p, i) => buildProductCard(p, i)).join('');
  lucide.createIcons();
}

function buildProductCard(p, delay = 0) {
  const profile     = p.profiles || {};
  const initial     = (profile.username || 'S')[0].toUpperCase();
  const avatarHtml  = profile.avatar_url
    ? `<img src="${profile.avatar_url}" alt="${profile.username}" loading="lazy">`
    : initial;

  const verifiedBadge = profile.is_verified
    ? `<span class="verified-badge"><i data-lucide="check-circle" style="width:11px;height:11px"></i> Verified</span>`
    : '';

  const imgHtml = p.image_url
    ? `<img src="${p.image_url}" alt="${escHtml(p.name)}" loading="lazy">`
    : `<div class="card-img-placeholder"><i data-lucide="image" style="width:32px;height:32px;opacity:0.3"></i><span>No image</span></div>`;

  return `
    <div class="product-card" onclick="openProductDetail('${p.id}')"
         style="animation-delay:${delay * 40}ms">
      <div class="card-img-wrap">
        ${imgHtml}
        <span class="card-category-badge">${escHtml(p.category || 'General')}</span>
      </div>
      <div class="card-body">
        <div class="card-name">${escHtml(p.name)}</div>
        <div class="card-price">${formatPrice(p.price)}</div>
        <div class="card-seller">
          <div class="card-seller-avatar">${avatarHtml}</div>
          <span class="card-seller-name">${escHtml(profile.username || 'Seller')}</span>
          ${verifiedBadge}
        </div>
      </div>
    </div>
  `;
}

/* ── Skeleton Loading ────────────────────────────────────────── */
function showSkeletons(count = 6) {
  const grid = document.getElementById('products-grid');
  if (!grid || State.products.length > 0) return;
  grid.innerHTML = Array.from({ length: count }, () => `
    <div class="skeleton-card">
      <div class="skeleton skeleton-img"></div>
      <div class="skeleton-line skeleton h-20 w-60" style="margin-top:14px"></div>
      <div class="skeleton-line skeleton w-40"></div>
      <div class="skeleton-line skeleton w-60" style="margin-top:10px;margin-bottom:14px"></div>
    </div>
  `).join('');
}

/* ── Guides ──────────────────────────────────────────────────── */
function renderGuides() {
  const grid = document.getElementById('guides-grid');
  if (!grid) return;

  if (State.guides.length === 0) {
    grid.innerHTML = '<p class="text-muted text-sm">No guides available yet.</p>';
    return;
  }

  grid.innerHTML = State.guides.map((g) => buildGuideCard(g)).join('');
  lucide.createIcons();
}

function buildGuideCard(g) {
  const date    = new Date(g.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const excerpt = (g.content || '').replace(/\n/g, ' ').substring(0, 160);
  const imgHtml = g.image_url
    ? `<img src="${g.image_url}" alt="${escHtml(g.title)}" loading="lazy">`
    : `<i data-lucide="book-open" class="guide-icon" style="width:40px;height:40px;opacity:0.5"></i>`;

  return `
    <div class="guide-card" onclick="openGuideDetail('${g.id}')">
      <div class="guide-img">${imgHtml}</div>
      <div class="guide-body">
        <div class="guide-meta">
          <span class="guide-tag">${escHtml(g.category || 'Guide')}</span>
          <span class="guide-date">${date}</span>
        </div>
        <div class="guide-title">${escHtml(g.title)}</div>
        <div class="guide-excerpt">${escHtml(excerpt)}${excerpt.length >= 160 ? '…' : ''}</div>
        <div class="guide-footer">
          <span>${escHtml(g.author || 'SellIt Team')}</span>
          <span class="guide-read-more">
            Read more <i data-lucide="arrow-right" style="width:13px;height:13px"></i>
          </span>
        </div>
      </div>
    </div>
  `;
}

/* Fallback guides when DB is unreachable */
function getFallbackGuides() {
  return [
    {
      id: 'f1',
      title: '10 Tips to Sell Faster on SellIt',
      category: 'Selling Tips',
      author: 'SellIt Team',
      content: 'Great product photos make a huge difference. Use natural lighting and show multiple angles. Write a detailed description with key specs, condition, and why you are selling. Price competitively by checking similar listings. Respond to buyers quickly — speed builds trust. Keep your WhatsApp notifications on.',
      created_at: new Date().toISOString(),
      image_url: null,
    },
    {
      id: 'f2',
      title: 'How to Stay Safe When Buying Online',
      category: 'Safety',
      author: 'SellIt Team',
      content: 'Always verify the seller profile before making payment. Look for the Verified Seller badge. Never send full payment before seeing the item. Prefer public meeting places for physical item exchanges. Use the built-in WhatsApp chat to keep communication records. If a deal seems too good to be true, it probably is.',
      created_at: new Date(Date.now() - 86400000).toISOString(),
      image_url: null,
    },
    {
      id: 'f3',
      title: 'Writing Descriptions That Convert',
      category: 'Content',
      author: 'SellIt Team',
      content: 'A great listing description answers every question a buyer might have. Start with a compelling opening sentence, then cover: brand, model, condition, specifications, included accessories, reason for selling, and your preferred payment method. Use short paragraphs. Bullet points work well for specs. Aim for at least 100 words to build buyer confidence.',
      created_at: new Date(Date.now() - 172800000).toISOString(),
      image_url: null,
    },
  ];
}

/* ── Stats ───────────────────────────────────────────────────── */
async function renderStats() {
  const stats = await fetchStats();
  const el = document.getElementById('stat-products');
  if (el) el.textContent = stats.products;
}

/* ── Load More Button ────────────────────────────────────────── */
function updateLoadMoreBtn() {
  const btn = document.getElementById('load-more-btn');
  if (!btn) return;
  btn.style.display = State.hasMore ? 'inline-flex' : 'none';
}

/* ============================================================
   MODALS
   ============================================================ */
const MODALS = {
  auth:           document.getElementById('modal-auth'),
  'post-product': document.getElementById('modal-post-product'),
  dashboard:      document.getElementById('modal-dashboard'),
  'product-detail': document.getElementById('modal-product-detail'),
  'guide-detail': document.getElementById('modal-guide-detail'),
};

function openModal(name) {
  closeAllModals();
  const el = MODALS[name] || document.getElementById(`modal-${name}`);
  if (!el) return;
  el.classList.add('open');
  document.body.style.overflow = 'hidden';

  if (name === 'dashboard') renderDashboard();
}

function closeModal(name) {
  const el = MODALS[name] || document.getElementById(`modal-${name}`);
  if (!el) return;
  el.classList.remove('open');
  document.body.style.overflow = '';
}

function closeAllModals() {
  Object.values(MODALS).forEach((el) => el?.classList.remove('open'));
  document.body.style.overflow = '';
}

// Close on overlay click
document.querySelectorAll('.modal-overlay').forEach((overlay) => {
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeAllModals();
  });
});

// Close on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllModals();
});

/* ── Auth Modal ──────────────────────────────────────────────── */
function setAuthTab(tab) {
  document.querySelectorAll('.auth-tab').forEach((t) => t.classList.remove('active'));
  document.querySelector(`[data-tab="${tab}"]`)?.classList.add('active');

  document.getElementById('form-login').classList.toggle('hidden', tab !== 'login');
  document.getElementById('form-register').classList.toggle('hidden', tab !== 'register');
}

async function handleLogin(e) {
  e.preventDefault();
  const email    = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const btn      = document.getElementById('login-btn');

  if (!email || !password) { toast('Please fill in all fields', 'warning'); return; }

  setLoading(btn, true, 'Signing in...');
  try {
    await signIn(email, password);
    // Auth state change will handle the rest via listener
  } catch (err) {
    toast(err.message || 'Login failed', 'error');
  } finally {
    setLoading(btn, false, 'Sign In');
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const username = document.getElementById('reg-username').value.trim();
  const email    = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;
  const btn      = document.getElementById('register-btn');

  if (!username || !email || !password) { toast('Please fill in all fields', 'warning'); return; }
  if (password.length < 6) { toast('Password must be at least 6 characters', 'warning'); return; }

  setLoading(btn, true, 'Creating account...');
  try {
    await signUp(email, password, username);
    toast('Account created! Check your email to verify.', 'success');
    closeModal('auth');
  } catch (err) {
    toast(err.message || 'Registration failed', 'error');
  } finally {
    setLoading(btn, false, 'Create Account');
  }
}

/* Password strength indicator */
document.getElementById('reg-password')?.addEventListener('input', (e) => {
  const val   = e.target.value;
  const bars  = document.querySelectorAll('.strength-bar');
  const score = getPasswordScore(val);
  const colors = ['', '#ef4444', '#f59e0b', '#4f46e5', '#22c55e'];
  bars.forEach((b, i) => {
    b.style.background = i < score ? colors[score] : 'var(--bg-overlay)';
  });
});

function getPasswordScore(pw) {
  let s = 0;
  if (pw.length >= 6)  s++;
  if (pw.length >= 10) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return s;
}

/* ── Post Product Modal ──────────────────────────────────────── */
let selectedImageFile = null;

function initPostProductForm() {
  const area = document.getElementById('img-upload-area');
  const inp  = document.getElementById('product-image-input');

  if (!area || !inp) return;

  // Drag-and-drop
  area.addEventListener('dragover', (e) => { e.preventDefault(); area.classList.add('drag-over'); });
  area.addEventListener('dragleave', () => area.classList.remove('drag-over'));
  area.addEventListener('drop', (e) => {
    e.preventDefault();
    area.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) handleImageSelected(file);
  });

  inp.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) handleImageSelected(file);
  });
}

async function handleImageSelected(file) {
  if (!file.type.startsWith('image/')) {
    toast('Please select an image file', 'warning');
    return;
  }

  const preview = document.getElementById('img-preview');
  const area    = document.getElementById('img-upload-area');

  // Show original size
  const origKB = (file.size / 1024).toFixed(0);

  // Show preview
  const url = URL.createObjectURL(file);
  if (preview) {
    preview.classList.remove('hidden');
    preview.querySelector('img').src = url;
  }
  if (area) area.classList.add('hidden');

  // Will compress on submit
  selectedImageFile = file;
  toast(`Image selected (${origKB} KB) — will compress on upload`, 'info');
}

function removeSelectedImage() {
  selectedImageFile = null;
  const preview = document.getElementById('img-preview');
  const area    = document.getElementById('img-upload-area');
  const inp     = document.getElementById('product-image-input');

  if (preview) preview.classList.add('hidden');
  if (area)    area.classList.remove('hidden');
  if (inp)     inp.value = '';
}

async function handlePostProduct(e) {
  e.preventDefault();

  if (!State.user) { openModal('auth'); return; }

  const form = {
    name:        document.getElementById('p-name').value.trim(),
    price:       document.getElementById('p-price').value.trim(),
    category:    document.getElementById('p-category').value,
    whatsapp:    document.getElementById('p-whatsapp').value.trim(),
    description: document.getElementById('p-description').value.trim(),
  };

  // Validation
  if (!form.name || !form.price || !form.category || !form.whatsapp || !form.description) {
    toast('Please fill in all required fields', 'warning');
    return;
  }

  const wordCount = form.description.trim().split(/\s+/).filter(Boolean).length;
  if (wordCount < 100) {
    toast(`Description needs at least 100 words (currently ${wordCount})`, 'warning');
    return;
  }

  if (!/^\+?[0-9\s\-()]{7,20}$/.test(form.whatsapp)) {
    toast('Enter a valid WhatsApp number (e.g. +2348012345678)', 'warning');
    return;
  }

  const btn = document.getElementById('post-product-btn');
  setLoading(btn, true, 'Posting...');

  // Show progress
  const progressWrap = document.getElementById('compress-progress');
  const progressBar  = document.getElementById('compress-bar');
  if (progressWrap) progressWrap.classList.remove('hidden');

  try {
    await createProduct(form, selectedImageFile);
    toast('Product posted successfully!', 'success');
    closeModal('post-product');
    resetPostProductForm();
    fetchProducts(true);
  } catch (err) {
    console.error('Post product error:', err);
    toast(err.message || 'Failed to post product', 'error');
  } finally {
    setLoading(btn, false, 'Post Product');
    if (progressWrap) progressWrap.classList.add('hidden');
    if (progressBar)  progressBar.style.width = '0';
  }
}

function resetPostProductForm() {
  document.getElementById('form-post-product')?.reset();
  selectedImageFile = null;
  document.getElementById('img-preview')?.classList.add('hidden');
  document.getElementById('img-upload-area')?.classList.remove('hidden');
  document.getElementById('word-count')?.classList.remove('ok', 'warn');
}

// Word count tracker
document.getElementById('p-description')?.addEventListener('input', (e) => {
  const words = e.target.value.trim().split(/\s+/).filter(Boolean).length;
  const el    = document.getElementById('word-count');
  if (!el) return;
  el.textContent = `${words} / 100 words minimum`;
  el.className   = 'word-count ' + (words >= 100 ? 'ok' : words >= 60 ? 'warn' : '');
});

/* ── Product Detail Modal ────────────────────────────────────── */
async function openProductDetail(productId) {
  const product = State.products.find((p) => p.id === productId);
  if (!product) return;

  openModal('product-detail');
  renderProductDetail(product);
}

function renderProductDetail(p) {
  const container = document.getElementById('product-detail-content');
  if (!container) return;

  const profile = p.profiles || {};
  const initial = (profile.username || 'S')[0].toUpperCase();
  const waNum   = (p.whatsapp_link || '').replace(/\D/g, '');
  const waMsg   = encodeURIComponent(`Hi, I am interested in your listing: *${p.name}* priced at ${formatPrice(p.price)} on SellIt.`);
  const waLink  = `https://wa.me/${waNum}?text=${waMsg}`;

  const verifiedHtml = profile.is_verified
    ? `<span class="verified-badge"><i data-lucide="check-circle" style="width:14px;height:14px"></i> Verified Seller</span>`
    : '';

  const imgHtml = p.image_url
    ? `<img class="product-detail-img" src="${p.image_url}" alt="${escHtml(p.name)}" loading="lazy">`
    : `<div class="product-detail-img-placeholder"><i data-lucide="image" style="width:48px;height:48px;opacity:0.2"></i></div>`;

  container.innerHTML = `
    ${imgHtml}
    <div class="product-detail-price">${formatPrice(p.price)}</div>
    <div class="product-detail-name">${escHtml(p.name)}</div>
    <div class="product-meta-row">
      <span class="chip" style="cursor:default">${escHtml(p.category || 'General')}</span>
      ${verifiedHtml}
    </div>
    <div class="product-detail-desc">${escHtml(p.description || '')}</div>
    <div class="seller-info-box">
      <div class="seller-info-avatar">
        ${profile.avatar_url
          ? `<img src="${profile.avatar_url}" alt="${profile.username}" loading="lazy">`
          : initial}
      </div>
      <div>
        <div class="seller-info-name">${escHtml(profile.username || 'Seller')}</div>
        <div class="seller-info-sub">Seller ${verifiedHtml}</div>
      </div>
    </div>
    ${waNum
      ? `<a class="btn btn-whatsapp btn-full" href="${waLink}" target="_blank" rel="noopener noreferrer">
           <i data-lucide="message-circle" style="width:18px;height:18px"></i>
           Buy Now via WhatsApp
         </a>`
      : `<div class="text-muted text-sm">Contact info not available</div>`}
  `;

  lucide.createIcons();
}

/* ── Guide Detail Modal ──────────────────────────────────────── */
function openGuideDetail(guideId) {
  const guide = State.guides.find((g) => g.id == guideId);
  if (!guide) return;

  openModal('guide-detail');

  const container = document.getElementById('guide-detail-content');
  if (!container) return;

  const date = new Date(guide.created_at).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric',
  });

  container.innerHTML = `
    ${guide.image_url
      ? `<img class="guide-detail-img" src="${guide.image_url}" alt="${escHtml(guide.title)}" loading="lazy">`
      : ''}
    <div class="guide-meta" style="margin-bottom:14px">
      <span class="guide-tag">${escHtml(guide.category || 'Guide')}</span>
      <span class="guide-date">${date}</span>
      <span class="guide-date">By ${escHtml(guide.author || 'SellIt Team')}</span>
    </div>
    <div class="guide-detail-title">${escHtml(guide.title)}</div>
    <div class="guide-detail-content">${escHtml(guide.content || '')}</div>
  `;
}

/* ── Dashboard Modal ─────────────────────────────────────────── */
async function renderDashboard() {
  if (!State.user || !State.profile) {
    openModal('auth');
    return;
  }

  // Update user info display
  const nameEl = document.getElementById('dash-username');
  const roleEl = document.getElementById('dash-role');
  if (nameEl) nameEl.textContent = State.profile.username || State.user.email;
  if (roleEl) {
    roleEl.innerHTML = State.profile.is_verified
      ? `<span class="verified-badge"><i data-lucide="check-circle" style="width:12px;height:12px"></i> Verified Seller</span>`
      : `<span class="text-muted text-sm">${State.sellerMode ? 'Seller' : 'Buyer'}</span>`;
  }

  // Seller mode toggle
  const toggle = document.getElementById('seller-toggle');
  if (toggle) toggle.checked = State.sellerMode;

  // Listings
  await renderMyListings();
  await renderStats();
  lucide.createIcons();
}

async function renderMyListings() {
  const grid = document.getElementById('my-listings-grid');
  if (!grid) return;

  grid.innerHTML = '<p class="text-muted text-sm">Loading...</p>';

  try {
    const listings = await fetchMyListings();
    if (listings.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="padding:32px 0">
          <i data-lucide="package" style="width:32px;height:32px;opacity:0.3"></i>
          <p>You have no active listings yet</p>
        </div>
      `;
      lucide.createIcons();
      return;
    }

    grid.innerHTML = listings.map((l) => `
      <div class="listing-card">
        <div class="listing-card-img">
          ${l.image_url
            ? `<img src="${l.image_url}" alt="${escHtml(l.name)}" loading="lazy">`
            : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:var(--text-muted)"><i data-lucide="image" style="width:24px;height:24px;opacity:0.3"></i></div>`}
        </div>
        <div class="listing-card-body">
          <div class="listing-card-name">${escHtml(l.name)}</div>
          <div class="listing-card-price">${formatPrice(l.price)}</div>
          <div class="listing-actions">
            <button class="btn btn-sm btn-danger" onclick="handleDeleteListing('${l.id}')">
              <i data-lucide="trash-2" style="width:12px;height:12px"></i> Delete
            </button>
          </div>
        </div>
      </div>
    `).join('');

    lucide.createIcons();
  } catch (err) {
    grid.innerHTML = '<p class="text-muted text-sm">Failed to load listings</p>';
  }
}

async function handleDeleteListing(id) {
  if (!confirm('Delete this listing?')) return;
  try {
    await deleteProduct(id);
    toast('Listing deleted', 'info');
    renderMyListings();
    fetchProducts(true);
  } catch (err) {
    toast('Failed to delete listing', 'error');
  }
}

async function handleSellerToggle(checked) {
  State.sellerMode = checked;

  // Update profile in DB
  try {
    await updateProfile(State.user.id, { is_seller: checked });
    State.profile.is_seller = checked;
  } catch (err) {
    console.warn('Failed to sync seller mode:', err);
  }

  const postBtn = document.getElementById('post-btn');
  if (postBtn) postBtn.style.display = checked ? '' : 'none';

  toast(checked ? 'Seller Mode activated' : 'Switched to Buyer Mode', 'info');
}

/* ============================================================
   SEARCH & FILTER
   ============================================================ */
let searchTimeout;

function handleSearch(value) {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(() => {
    State.searchQuery = value;
    fetchProducts(true);
  }, 400);
}

function filterCategory(cat) {
  State.activeCategory = cat;

  document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
  document.querySelector(`[data-cat="${cat}"]`)?.classList.add('active');

  fetchProducts(true);
}

/* ============================================================
   UTILITIES
   ============================================================ */
function formatPrice(price) {
  if (!price && price !== 0) return 'Contact for price';
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(price);
}

function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function setLoading(btn, loading, text) {
  if (!btn) return;
  btn.disabled = loading;
  btn.innerHTML = loading
    ? `<span class="splash-spinner" style="width:16px;height:16px;border-width:2px;display:inline-block"></span> ${text}`
    : text;
}

/* ── Toast ───────────────────────────────────────────────────── */
function toast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const icons = {
    success: 'check-circle',
    error:   'alert-circle',
    warning: 'alert-triangle',
    info:    'info',
  };

  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `
    <span class="toast-icon">
      <i data-lucide="${icons[type] || 'info'}" style="width:16px;height:16px"></i>
    </span>
    <span>${escHtml(message)}</span>
  `;

  container.appendChild(el);
  lucide.createIcons();

  setTimeout(() => {
    el.classList.add('removing');
    el.addEventListener('animationend', () => el.remove());
  }, 3800);
}

/* ── Navbar scroll effect ────────────────────────────────────── */
window.addEventListener('scroll', () => {
  const nav = document.querySelector('.navbar');
  if (nav) nav.classList.toggle('scrolled', window.scrollY > 10);
}, { passive: true });

/* ============================================================
   AUTH STATE LISTENER
   ============================================================ */
db.auth.onAuthStateChange(async (event, session) => {
  if (session?.user) {
    State.user = session.user;
    try {
      // fetchOrCreateProfile never throws a 406 — it handles the
      // "0 rows" case by upserting a default profile automatically.
      State.profile    = await fetchOrCreateProfile(session.user);
      State.sellerMode = State.profile?.is_seller || false;
    } catch (err) {
      console.warn('[authStateChange] Could not load profile:', err);
    }

    if (event === 'SIGNED_IN') {
      toast(`Welcome back, ${State.profile?.username || 'friend'}!`, 'success');
      closeModal('auth');
    }
  } else {
    State.user       = null;
    State.profile    = null;
    State.sellerMode = false;
  }

  renderNav();
});

/* ============================================================
   SPLASH — shared hide utility
   Called by the safety timeout OR by data-ready path,
   whichever fires first. Idempotent: safe to call twice.
   ============================================================ */
function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash || splash.dataset.hidden) return;  // already gone

  // Mark immediately so a second caller is a no-op
  splash.dataset.hidden = '1';

  // CSS transition: opacity 0.5s ease (defined in inline <style>
  // in <head> so it's always available before style.css parses).
  splash.classList.add('fade-out');

  // Remove from DOM after the transition completes so it no
  // longer consumes memory or block pointer events.
  splash.addEventListener('transitionend', () => splash.remove(), { once: true });

  // Hard-remove fallback: if transitionend never fires (e.g. the
  // element was display:none or prefers-reduced-motion), clean up
  // after 600 ms so the DOM never leaks the node.
  setTimeout(() => splash?.remove(), 600);
}

/* ============================================================
   INIT
   ============================================================ */
async function init() {
  // ── Safety timeout — 2 000 ms hard ceiling ────────────────
  // If network is slow or Supabase is cold-starting, the user
  // sees the indigo layout + skeleton cards instead of a frozen
  // splash. The timeout is cancelled (clearTimeout) if Phase 1
  // completes faster than 2 s.
  const splashSafetyTimer = setTimeout(() => {
    console.warn('[init] Safety timeout fired — hiding splash before data ready');
    hideSplash();
  }, 2000);

  // ── PHASE 1: Fast synchronous setup (target < 200 ms) ─────
  // Nothing here awaits a network call, so this block completes
  // almost instantly regardless of connection speed.

  // 1a. Network status banner (reads navigator.onLine — sync)
  updateNetworkStatus();

  // 1b. Register SW — fire-and-forget, NOT awaited.
  //     SW registration is not on the critical path; delaying
  //     it by even 50 ms has zero UX impact.
  registerSW();

  // 1c. Restore cached Supabase session.
  //     getSession() reads from localStorage — typically < 5 ms,
  //     no network round-trip needed for a returning user.
  try {
    const { data: { session } } = await db.auth.getSession();
    if (session?.user) {
      State.user = session.user;
      try {
        State.profile    = await fetchOrCreateProfile(session.user);
        State.sellerMode = State.profile?.is_seller || false;
      } catch (_) {
        // Non-fatal — user can still browse anonymously.
      }
    }
  } catch (err) {
    console.warn('[init] getSession failed:', err);
  }

  // 1d. Render nav and form handlers with whatever auth state we have
  renderNav();
  initPostProductForm();

  // ── Hide splash — Phase 1 complete ────────────────────────
  // Cancel the safety timer (we got here in time) and reveal
  // the app shell. The skeleton cards are already showing from
  // showSkeletons() which fetchProducts() will call in Phase 2.
  clearTimeout(splashSafetyTimer);
  hideSplash();

  // ── PHASE 2: Background data fetching (non-blocking) ──────
  // These run concurrently AFTER the splash is gone. The user
  // sees skeleton cards, then real content replaces them when
  // the network responds. No await — we don't want to hold the
  // call stack here.
  fetchProducts(true).catch((err) =>
    console.error('[init] fetchProducts failed:', err)
  );
  fetchGuides().catch((err) =>
    console.error('[init] fetchGuides failed:', err)
  );
}

/* Run as soon as the DOM is parsed — don't wait for images/CSS */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  // readyState is 'interactive' or 'complete' — DOM already ready
  init();
}

/* Expose globals for inline event handlers */
window.openModal             = openModal;
window.closeModal            = closeModal;
window.closeAllModals        = closeAllModals;
window.setAuthTab            = setAuthTab;
window.handleLogin           = handleLogin;
window.handleRegister        = handleRegister;
window.signOut               = signOut;
window.handlePostProduct     = handlePostProduct;
window.removeSelectedImage   = removeSelectedImage;
window.openProductDetail     = openProductDetail;
window.openGuideDetail       = openGuideDetail;
window.filterCategory        = filterCategory;
window.handleSearch          = handleSearch;
window.handleInstall         = handleInstall;
window.handleSellerToggle    = handleSellerToggle;
window.handleDeleteListing   = handleDeleteListing;
window.fetchProducts         = fetchProducts;