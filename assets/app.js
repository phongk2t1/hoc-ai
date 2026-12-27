/* Học AI cùng thầy giáo Nguyễn Phong — giao diện GitHub Pages gọi API Google Apps Script. */
'use strict';

const CFG = window.APP_CONFIG || {};
const LS_TOKEN = 'hocai_token';
const LS_PHONE = 'study_user_phone';
const ICON = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>',
  vol: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path d="M16 9.5l5 5M21 9.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  full: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  logout: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};

let token = '', currentUser = null, videoList = [], currentVideo = null;
let player = null, isPlayerReady = false, pendingVideo = null;
let maxTimeViewed = 0, videoDuration = 0, checkInterval = null, heartbeatInterval = null;
let currentExam = null, adminCache = null;

/* ================= API ================= */

function apiConfigured() {
  return /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[^/]+\/exec/.test(CFG.API_URL || '') && CFG.API_URL.indexOf('DAN_URL') < 0;
}

// Các lệnh chỉ đọc / xác thực: an toàn để gửi lại khi máy chủ treo
const RETRYABLE = ['ping', 'authenticate', 'resume', 'getCourseData', 'getLeaderboard', 'getAdminData', 'getMasterMatrix', 'getModuleExam', 'getFinalExam'];
const API_TIMEOUT = 20000;

async function api(action, ...args) {
  if (!apiConfigured()) throw new Error('Chưa cấu hình API_URL trong config.js.');
  const tries = RETRYABLE.includes(action) ? 2 : 1;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await apiOnce(action, args, action === 'submitExam' ? 45000 : API_TIMEOUT); }
    catch (e) {
      lastErr = e;
      if (!e.timeout && !e.network) throw e; // lỗi nghiệp vụ: báo ngay
    }
  }
  throw lastErr;
}

async function apiOnce(action, args, timeoutMs) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, timeoutMs);
  let res;
  try {
    res = await fetch(CFG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, args }),
      redirect: 'follow',
      keepalive: action === 'saveProgress',
      signal: ctrl ? ctrl.signal : undefined
    });
  } catch (e) {
    clearTimeout(timer);
    const err = new Error(e && e.name === 'AbortError' ? 'Máy chủ phản hồi quá lâu. Vui lòng bấm lại.' : 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.');
    if (e && e.name === 'AbortError') err.timeout = true; else err.network = true;
    throw err;
  }
  let json;
  try { json = await res.json(); }
  catch (e) { clearTimeout(timer); const err = new Error('Máy chủ phản hồi không hợp lệ. Vui lòng thử lại.'); err.network = true; throw err; }
  clearTimeout(timer);
  if (!json.ok) {
    const err = new Error(json.error || 'Đã có lỗi xảy ra.');
    err.code = json.code || '';
    if (err.code === 'SESSION' && token && action !== 'resume') onSessionExpired();
    throw err;
  }
  return json.data;
}

/* ================= KHỞI ĐỘNG ================= */

const LS_RETURN = 'hocai_return';
const SS_PHONE = 'hocai_pending_phone';

window.addEventListener('DOMContentLoaded', async () => {
  if (CFG.TEACHER_IMAGE_URL) {
    const img = $('teacherImg');
    img.onload = () => { $('teacherFig').hidden = false; };
    img.src = CFG.TEACHER_IMAGE_URL;
  }
  if (CFG.CONTACT_EMAIL) { $('contactLink').href = 'mailto:' + CFG.CONTACT_EMAIL; $('contactLink').textContent = CFG.CONTACT_EMAIL; }
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) closeDialog(d.id); }));
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', e => { if (currentExam && !currentExam.saved) { e.preventDefault(); e.returnValue = ''; } });

  checkForUpdate();
  route(); // hiện ngay trang theo địa chỉ, không chờ máy chủ
  if (!apiConfigured()) { $('apiWarn').hidden = false; $('pathList').innerHTML = '<li class="path-empty">Chưa cấu hình máy chủ.</li>'; authReady = true; route(); return; }

  const savedToken = localStorage.getItem(LS_TOKEN);
  const savedPhone = localStorage.getItem(LS_PHONE);
  let restored = false;
  if (savedToken) {
    token = savedToken;
    // Gọi song song: khôi phục phiên + tải bài học
    const [r1] = await Promise.allSettled([api('resume', savedToken), loadCourseVideos()]);
    if (r1.status === 'fulfilled') { setUser(r1.value, true, true); restored = true; }
    else { localStorage.removeItem(LS_TOKEN); token = ''; }
  }
  if (!restored && savedPhone) {
    try {
      const res = await api('authenticate', savedPhone, '');
      if (res.exists && !res.requirePin) { setUser(res, true); restored = true; }
      else if (res.requirePin) { sessionStorage.setItem(SS_PHONE, savedPhone); sessionStorage.setItem('hocai_need_pin', '1'); }
    } catch (e) { /* cho đăng nhập lại */ }
  }
  if (!restored) { currentUser = null; loadCourseVideos(); applyLockState(); }
  authReady = true;
  route();
});

/* ================= TỰ CẬP NHẬT PHIÊN BẢN ================= */

/** So phiên bản đang chạy với bản mới nhất trên GitHub Pages; khác thì tải lại để bỏ bộ nhớ đệm cũ. */
async function checkForUpdate() {
  const cur = window.APP_VERSION;
  if (!cur || cur === 'dev') return;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) return;
    const v = (await r.json()).version;
    if (!v || v === cur) return;
    const key = 'hocai_reloaded_' + v;
    if (sessionStorage.getItem(key)) return; // tránh tải lại lặp
    sessionStorage.setItem(key, '1');
    if (currentExam) { toast('Đã có phiên bản mới của trang. Hãy tải lại sau khi nộp bài.'); return; }
    const url = new URL(location.href);
    url.searchParams.set('v', v);
    location.replace(url.toString());
  } catch (e) { /* bỏ qua */ }
}
setInterval(checkForUpdate, 5 * 60 * 1000);

/* ================= ĐIỀU HƯỚNG TRANG ================= */

let lastHash = location.hash;
let authReady = false;
function route() {
  const h = location.hash.replace(/\?.*$/, '');
  // Rời trang thi khi đang làm bài: hỏi lại
  if (currentExam && h !== lastHash && (lastHash === '#thi-het-mon' || lastHash.indexOf('#kiem-tra/') === 0)) {
    if (currentExam.saved) toast('Bài làm đã được lưu. Mở lại bài kiểm tra để làm tiếp.');
    else if (!confirm('Rời trang làm bài? Bài làm chưa nộp sẽ bị mất.')) { history.replaceState(null, '', lastHash); return; }
    currentExam = null;
  }
  lastHash = h;
  const view = h === '#dang-nhap' || h === '#dang-ky' ? 'viewAuth' : h === '#thi-het-mon' ? 'viewFinal' : h.indexOf('#kiem-tra/') === 0 ? 'viewModule' : h === '#thong-tin' ? 'viewProfile' : 'viewHome';
  ['viewHome', 'viewAuth', 'viewFinal', 'viewModule', 'viewProfile'].forEach(v => { $(v).hidden = v !== view; });
  $('finalBar').hidden = $('finalBar').hidden || view !== 'viewFinal';
  if (view !== 'viewModule') $('moduleBar').hidden = true;
  if (view !== 'viewFinal') $('finalBar').hidden = true;
  if (view !== 'viewHome' && $('playerFrame').classList.contains('fake-full')) toggleFullscreen();
  if (view !== 'viewHome' && player && typeof player.pauseVideo === 'function') { try { player.pauseVideo(); } catch (e) {} }
  window.scrollTo(0, 0);

  if (view === 'viewAuth') {
    if (currentUser && authReady) { goReturn(); return; }
    const phone = sessionStorage.getItem(SS_PHONE) || '';
    $('inputPhone').value = phone;
    if (h === '#dang-ky') showRegister(phone);
    else if (phone && sessionStorage.getItem('hocai_need_pin')) showStep('stepAdminPin');
    else showStep('stepPhone');
  } else if (view === 'viewFinal') {
    if (!currentExam) resetFinalPage();
    if (!authReady) { const b = $('btnStartFinal'); b.disabled = true; b.textContent = 'Đang kiểm tra đăng nhập…'; return; }
    if (!currentUser) { sessionStorage.setItem(LS_RETURN, '#thi-het-mon'); location.hash = '#dang-nhap'; toast('Đăng nhập để thi hết môn.'); return; }
    if (!currentExam && restoreExam('FINAL', '')) $('finalIntro').hidden = true;
  } else if (view === 'viewProfile') {
    openProfilePage();
  } else if (view === 'viewModule') {
    openModulePage(decodeURIComponent(h.slice('#kiem-tra/'.length)));
  }
}

function goReturn() {
  const r = sessionStorage.getItem(LS_RETURN) || '';
  sessionStorage.removeItem(LS_RETURN);
  sessionStorage.removeItem(SS_PHONE);
  sessionStorage.removeItem('hocai_need_pin');
  if (location.hash === r || (!r && !location.hash)) { route(); return; }
  if (r) { location.hash = r; return; }
  history.pushState(null, '', location.pathname + location.search);
  route();
}

/* ================= SỬA THÔNG TIN ================= */

function openProfilePage() {
  const b = $('btnSaveProfile');
  if (!authReady) { b.disabled = true; b.textContent = 'Đang kiểm tra đăng nhập…'; return; }
  if (!currentUser) { sessionStorage.setItem(LS_RETURN, '#thong-tin'); location.hash = '#dang-nhap'; toast('Đăng nhập để sửa thông tin.'); return; }
  b.disabled = false; b.textContent = 'Lưu lại thay đổi';
  $('profPhone').value = currentUser.phone || '';
  $('profName').value = currentUser.fullName || '';
  $('profUnit').value = currentUser.unit || '';
  $('profEmail').value = currentUser.email || '';
  setTimeout(() => $('profName').focus(), 60);
}

async function saveProfile() {
  const data = { fullName: $('profName').value.trim(), unit: $('profUnit').value.trim(), email: $('profEmail').value.trim() };
  if (!data.fullName || !data.unit) { toast('Điền họ tên và đơn vị công tác.', true); return; }
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) { toast('Email không hợp lệ.', true); $('profEmail').focus(); return; }
  await withBusy('btnSaveProfile', 'Đang lưu', async () => {
    let r;
    try { r = await api('updateProfile', token, data); }
    catch (e) {
      if (e.code === 'BAD_ACTION') throw new Error('Máy chủ chưa được cập nhật chức năng lưu thông tin. Vui lòng báo quản trị viên.');
      throw e;
    }
    currentUser = Object.assign({}, currentUser, r.user);
    renderUserChip();
    toast('Đã lưu thay đổi thông tin.');
  });
}

/* ================= ĐĂNG NHẬP ================= */

function focusLogin() {
  if (location.hash === '' && !$('welcome').hidden) {
    $('welcome').scrollIntoView({ behavior: 'smooth' });
    setTimeout(() => $('heroPhone').focus(), 300);
  } else location.hash = '#dang-nhap';
}

function usePhoneStep() {
  sessionStorage.removeItem(SS_PHONE);
  sessionStorage.removeItem('hocai_need_pin');
  $('inputPhone').value = '';
  if (location.hash !== '#dang-nhap') location.hash = '#dang-nhap'; else showStep('stepPhone');
}

function showRegister(phone) {
  $('regPhoneShow').textContent = phone || '';
  $('regNotice').hidden = !phone;
  $('regNoticeNew').hidden = !!phone;
  $('regPhoneWrap').hidden = !!phone;
  $('btnOtherPhone').hidden = !phone;
  $('regPhone').value = phone || '';
  showStep('stepRegister');
}

function showStep(id) {
  ['stepPhone', 'stepAdminPin', 'stepRegister'].forEach(s => { $(s).hidden = s !== id; });
  $('authTitle').textContent = id === 'stepRegister' ? 'Tạo tài khoản học' : id === 'stepAdminPin' ? 'Xác nhận quản trị' : 'Đăng nhập học tập';
  setTimeout(() => { const f = $(id).querySelector('input:not([type=hidden])'); if (f) f.focus(); }, 60);
}

/** Xử lý kết quả kiểm tra số điện thoại: đã có thì vào học, số mới thì chuyển sang trang đăng ký. */
function handleAuthResult(res, phone) {
  if (res.exists && !res.requirePin) { setUser(res); goReturn(); return; }
  sessionStorage.setItem(SS_PHONE, res.phone || phone);
  if (res.requirePin) {
    sessionStorage.setItem('hocai_need_pin', '1');
    if (location.hash !== '#dang-nhap') location.hash = '#dang-nhap'; else showStep('stepAdminPin');
  } else if (location.hash !== '#dang-ky') location.hash = '#dang-ky';
  else showRegister(res.phone);
}

async function loginFromHero() {
  const phone = $('heroPhone').value.trim();
  if (!phone) return;
  await withBusy('heroLoginBtn', 'Đang kiểm tra', async () => handleAuthResult(await api('authenticate', phone, ''), phone));
}

async function verifyPhone() {
  const phone = $('inputPhone').value.trim();
  if (!phone) { toast('Nhập số điện thoại để tiếp tục.', true); return; }
  await withBusy('btnPhoneNext', 'Đang kiểm tra', async () => handleAuthResult(await api('authenticate', phone, ''), phone));
}

async function verifyAdminPin() {
  const pin = $('inputAdminPin').value.trim();
  if (!pin) { toast('Nhập mã xác nhận để tiếp tục.', true); return; }
  const phone = sessionStorage.getItem(SS_PHONE) || $('inputPhone').value.trim();
  await withBusy('btnConfirmPin', 'Đang xác nhận', async () => {
    try {
      const res = await api('authenticate', phone, pin);
      if (res.exists && !res.requirePin) { setUser(res); goReturn(); }
      else if (!res.exists) { sessionStorage.removeItem('hocai_need_pin'); location.hash = '#dang-ky'; }
    } finally { $('inputAdminPin').value = ''; }
  });
}

async function completeRegistration() {
  const data = { phone: ($('regPhoneWrap').hidden ? sessionStorage.getItem(SS_PHONE) : $('regPhone').value.trim()) || $('inputPhone').value.trim(), fullName: $('regName').value.trim(), unit: $('regUnit').value.trim(), email: $('regEmail').value.trim() };
  if (!data.phone) { toast('Nhập số điện thoại.', true); $('regPhone').focus(); return; }
  if (!data.fullName || !data.unit) { toast('Điền họ tên và đơn vị công tác.', true); return; }
  await withBusy('btnRegisterSubmit', 'Đang tạo tài khoản', async () => {
    setUser(await api('register', data, ''));
    goReturn();
    toast('Đã tạo tài khoản. Chúc bạn học tốt!');
  });
}

function setUser(res, silent, courseLoaded) {
  if (!res || !res.user) return;
  token = res.token; currentUser = res.user;
  localStorage.setItem(LS_TOKEN, token);
  localStorage.setItem(LS_PHONE, currentUser.phone);
  renderUserChip();
  $('adminBtn').hidden = !currentUser.isAdmin;
  $('welcome').hidden = true;
  applyLockState();
  if (courseLoaded && videoList.length) { renderPath(); updateRing(); if (currentVideo) selectVideo(currentVideo, true); return; }
  currentVideo = null;
  loadCourseVideos();
}

function renderUserChip() {
  $('userArea').innerHTML = '<div class="user-chip"><a class="chip-link" href="#thong-tin" title="Sửa thông tin cá nhân"><span class="avatar" aria-hidden="true">' + esc(initials(currentUser.fullName)) + '</span>' +
    '<span class="who"><b>' + esc(currentUser.fullName) + '</b><span>' + (currentUser.isAdmin ? 'Quản trị viên' : esc(currentUser.unit || 'Học viên')) + '</span></span></a>' +
    '<a class="chip-edit" href="#thong-tin">Sửa thông tin</a>' +
    '<button class="icon-btn" type="button" onclick="logout()" title="Đăng xuất" aria-label="Đăng xuất">' + ICON.logout + '</button></div>';
}

function onSessionExpired() {
  token = ''; currentUser = null;
  localStorage.removeItem(LS_TOKEN);
  toast('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', true);
  setTimeout(() => location.reload(), 1500);
}

async function logout() {
  saveProgressNow(false);
  const t = token;
  localStorage.removeItem(LS_TOKEN);
  localStorage.removeItem(LS_PHONE);
  clearDraft('MODUL'); clearDraft('FINAL');
  currentExam = null;
  try { if (t) await api('logout', t); } catch (e) {}
  location.reload();
}

function applyLockState() {
  $('lockScreen').hidden = !!currentUser;
  $('playerFrame').classList.toggle('locked', !currentUser);
  if (!currentUser && player && typeof player.pauseVideo === 'function') player.pauseVideo();
}

/* ================= LỘ TRÌNH ================= */

async function loadCourseVideos() {
  try {
    const data = await api('getCourseData', token);
    videoList = data.videos || [];
    $('factLessons').textContent = videoList.length || 16;
    renderPath();
    updateRing();
    if (videoList.length && !currentVideo) selectVideo(videoList.find(v => !v.completed) || videoList[0], true);
  } catch (e) { $('pathList').innerHTML = '<li class="path-empty">' + esc(e.message) + '</li>'; }
}

function renderPath() {
  const list = $('pathList');
  const q = ($('pathSearch').value || '').toLowerCase().trim();
  const items = videoList.map((v, i) => ({ v, i })).filter(x => !q || (x.v.title + ' ' + x.v.category).toLowerCase().includes(q));
  if (!videoList.length) { list.innerHTML = '<li class="path-empty">Chưa có bài học nào.</li>'; return; }
  if (!items.length) { list.innerHTML = '<li class="path-empty">Không tìm thấy bài học phù hợp.</li>'; return; }
  list.innerHTML = '';
  items.forEach(({ v, i }) => {
    const li = document.createElement('li');
    const partial = !v.completed && v.resumeTime > 10;
    li.className = 'path-item' + (v.completed ? ' done' : partial ? ' partial' : '') + (currentVideo && currentVideo.id === v.id ? ' current' : '');
    const status = v.completed ? 'Đã hoàn thành' : partial ? 'Đang học, dừng ở ' + fmt(v.resumeTime) : (v.category && v.category !== v.title ? v.category : 'Chưa học');
    li.innerHTML = '<button class="path-btn" type="button"' + (currentVideo && currentVideo.id === v.id ? ' aria-current="step"' : '') + '><span class="node">' +
      (v.completed ? ICON.check : (i + 1)) + '</span><span class="path-text"><b>' + esc(v.title) + '</b><small>' + esc(status) + '</small></span></button>';
    li.firstChild.onclick = () => { selectVideo(v); if (window.innerWidth <= 900) $('course').scrollIntoView({ behavior: 'smooth' }); };
    list.appendChild(li);
  });
}

function updateRing() {
  const done = videoList.filter(v => v.completed).length, total = videoList.length || 1;
  $('ringFill').style.strokeDashoffset = String(119.4 * (1 - done / total));
  $('ringPct').textContent = Math.round(done / total * 100) + '%';
  $('pathHello').textContent = currentUser ? 'Chào ' + (String(currentUser.fullName || '').trim().split(/\s+/).pop() || 'bạn') : 'Lộ trình khóa học';
  $('pathSummary').textContent = currentUser ? done + ' trên ' + videoList.length + ' bài đã hoàn thành' : videoList.length + ' bài học';
  updateStudyBar();
}

/** Nhắc học viên đã xong bao nhiêu, bài nào đang dở và nên học tiếp bài nào. */
function updateStudyBar() {
  if (!currentUser || !videoList.length) return;
  const total = videoList.length, left = videoList.filter(v => !v.completed), done = total - left.length;
  const partial = left.filter(v => v.resumeTime > 10).map(v => videoList.indexOf(v) + 1);
  const next = left[0], btn = $('btnStudyNext');
  $('studyDone').textContent = left.length ? 'Bạn đã hoàn thành ' + done + ' trên ' + total + ' bài' : 'Bạn đã hoàn thành cả ' + total + ' bài';
  $('studyHint').textContent = !left.length ? 'Còn bước cuối: thi hết môn.'
    : 'Còn ' + left.length + ' bài.' + (partial.length ? ' Đang học dở bài ' + partial.join(', ') + '.' : '');
  $('studyFill').style.width = done / total * 100 + '%';
  btn.hidden = next === currentVideo;
  btn.textContent = next ? (next.resumeTime > 10 ? 'Học tiếp bài ' : 'Học bài ') + (videoList.indexOf(next) + 1) : 'Thi hết môn';
  btn.onclick = next ? () => { selectVideo(next); $('playerFrame').scrollIntoView(); } : startFinalExam;
}

/** Ẩn danh sách bài để video rộng hết khung; nhớ lựa chọn cho lần sau. */
function togglePath(saved) {
  const hide = saved || !$('course').classList.contains('wide'), label = hide ? 'Hiện danh sách bài' : 'Ẩn danh sách bài';
  $('course').classList.toggle('wide', hide);
  $('btnTogglePath').textContent = $('ctlPath').title = label;
  $('ctlPath').setAttribute('aria-label', label);
  $('btnTogglePath').setAttribute('aria-expanded', String(!hide));
  try { localStorage.setItem('hocai_hide_path', hide ? '1' : ''); } catch (e) { /* chế độ riêng tư */ }
  if (hide && !saved) $('playerFrame').scrollIntoView();
}
try { if (localStorage.getItem('hocai_hide_path')) togglePath(true); } catch (e) { /* chế độ riêng tư */ }

function canSkip() { return currentUser && (currentUser.isAdmin || (currentVideo && currentVideo.completed)); }

function selectVideo(video, initial) {
  if (!initial) saveProgressNow(false);
  currentVideo = video;
  const idx = videoList.indexOf(video);
  renderPath();
  updateStudyBar();
  $('lessonMeta').textContent = 'Bài ' + (idx + 1) + ' trên ' + videoList.length + (video.category && video.category !== video.title ? '. Chủ đề: ' + video.category : '');
  $('lessonTitle').textContent = video.title;
  $('btnNext').hidden = idx >= videoList.length - 1;

  const resumeSec = (!video.completed && video.resumeTime > 5) ? video.resumeTime : 0;
  maxTimeViewed = resumeSec; videoDuration = 0;
  setWatch(0, 0);
  updateExamButton();
  if (resumeSec > 0) $('watchNote').textContent = 'Tiếp tục từ ' + fmt(resumeSec) + ', nơi bạn dừng lần trước.';

  if (!currentUser) { applyLockState(); return; }
  if (!video.youtubeId) { toast('Bài học này chưa có video.', true); return; }
  $('playerPoster').style.backgroundImage = 'url("https://i.ytimg.com/vi/' + encodeURIComponent(video.youtubeId) + '/hqdefault.jpg")';
  $('playerControls').hidden = false;
  $('playerFrame').classList.remove('is-started');
  setPlayingState(-1);
  fitVideo(video.youtubeId);
  if (isPlayerReady) player.loadVideoById({ videoId: video.youtubeId, startSeconds: resumeSec });
  else pendingVideo = { id: video.youtubeId, start: resumeSec };
  startProgressLock();
  startHeartbeat();
}

function nextLesson() {
  const i = videoList.indexOf(currentVideo);
  if (i >= 0 && i < videoList.length - 1) selectVideo(videoList[i + 1]);
}

function watchedEnough() { return videoDuration > 0 && maxTimeViewed >= videoDuration - 3; }

function updateExamButton() {
  const btn = $('btnModuleExam'), note = $('watchNote');
  if (!currentUser) { btn.disabled = true; note.className = 'watch-note'; note.textContent = 'Đăng nhập để học và làm bài kiểm tra.'; return; }
  const open = currentUser.isAdmin || (currentVideo && (currentVideo.completed || readDraft('MODUL', currentVideo.id))) || watchedEnough();
  btn.disabled = !open;
  note.className = 'watch-note' + (currentVideo && currentVideo.completed ? ' ok' : '');
  if (currentVideo && currentVideo.completed) note.textContent = 'Bạn đã hoàn thành bài này. Có thể xem lại và tua tự do.';
  else if (currentUser.isAdmin) note.textContent = 'Chế độ quản trị: tua tự do và làm bài kiểm tra bất kỳ lúc nào.';
  else if (open) note.textContent = 'Bạn đã xem hết video. Làm bài kiểm tra 10 câu, đạt từ 7 câu để hoàn thành.';
  else note.textContent = 'Xem hết video để mở bài kiểm tra hoàn thành bài học.';
}

function setWatch(cur, dur) {
  const pct = dur > 0 ? Math.min(100, (Math.max(cur, maxTimeViewed) / dur) * 100) : 0;
  $('watchFill').style.width = (currentVideo && currentVideo.completed ? 100 : pct) + '%';
  $('watchFill').parentElement.classList.toggle('done', !!(currentVideo && currentVideo.completed));
  $('watchFill').parentElement.setAttribute('aria-valuenow', String(Math.round(pct)));
  $('videoTimer').textContent = dur > 0 ? fmt(cur) + ' / ' + fmt(dur) : '0:00';
}

/* ================= VIDEO ================= */

function onYouTubeIframeAPIReady() {
  player = new YT.Player('player', {
    height: '100%', width: '100%', videoId: '',
    playerVars: { playsinline: 1, rel: 0, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, origin: location.origin },
    events: {
      onReady: () => {
        isPlayerReady = true;
        const fr = player.getIframe(); fr.title = 'Video bài học'; fr.tabIndex = -1;
        if (pendingVideo) { player.loadVideoById({ videoId: pendingVideo.id, startSeconds: pendingVideo.start }); pendingVideo = null; }
      },
      onStateChange: onPlayerStateChange
    }
  });
}
window.onYouTubeIframeAPIReady = onYouTubeIframeAPIReady;

let lastTick = 0;
/** Ghi nhận đoạn đã xem; nếu tua quá đoạn đó thì kéo về và trả về false. */
function trackProgress() {
  const cur = player.getCurrentTime(), dur = player.getDuration(), now = Date.now();
  if (dur > 0) videoDuration = dur;
  // Tính theo thời gian thật và tốc độ phát, vì trình duyệt làm chậm bộ đếm khi trang chạy nền
  const allowed = (now - lastTick) / 1000 * player.getPlaybackRate() + 2;
  lastTick = now;
  if (!canSkip() && cur > maxTimeViewed + allowed) {
    player.seekTo(maxTimeViewed, true);
    toast('Chỉ tua đến đoạn bạn đã xem. Hoàn thành bài kiểm tra để tua tự do.');
    return false;
  }
  maxTimeViewed = Math.max(maxTimeViewed, cur);
  return true;
}

function startProgressLock() {
  if (checkInterval) clearInterval(checkInterval);
  lastTick = Date.now();
  checkInterval = setInterval(() => {
    if (!player || typeof player.getCurrentTime !== 'function') return;
    if (!trackProgress()) return;
    setWatch(player.getCurrentTime(), videoDuration);
    updateControls(player.getCurrentTime(), videoDuration);
    if ($('btnModuleExam').disabled && watchedEnough()) updateExamButton();
  }, 500);
}

function startHeartbeat() {
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = setInterval(() => {
    if (player && typeof player.getPlayerState === 'function' && player.getPlayerState() === 1) saveProgressNow(true);
  }, 15000);
}

function saveProgressNow(playing) {
  if (!currentUser || !currentVideo || !player || typeof player.getCurrentTime !== 'function') return;
  const cur = player.getCurrentTime(), sec = canSkip() ? cur : Math.min(cur, maxTimeViewed); // không lưu vị trí tua vượt
  if (sec > 5) api('saveProgress', token, currentVideo.id, sec, !!playing).catch(() => {});
  if (!currentVideo.completed && sec > 0) currentVideo.resumeTime = Math.floor(sec);
}

function onPlayerStateChange(ev) {
  setPlayingState(ev.data);
  if (ev.data === YT.PlayerState.PAUSED) saveProgressNow(false);
  if (ev.data === YT.PlayerState.ENDED) {
    if (!trackProgress() || (!canSkip() && !watchedEnough())) { player.playVideo(); return; } // kéo thẳng đến cuối: chưa tính là xem hết, phát tiếp chỗ cũ
    saveProgressNow(false);
    updateExamButton();
    renderPath();
    if (currentVideo && !currentVideo.completed) toast('Bạn đã xem hết video. Hãy làm bài kiểm tra để hoàn thành bài học.');
    setTimeout(() => { try { player.seekTo(0, true); player.pauseVideo(); } catch (e) {} }, 400); // không dừng ở màn hình video gợi ý
  }
}

/* ---------- Trình phát riêng: che kín giao diện YouTube ---------- */

/** Vùng có hình trong ảnh: bỏ các cột, hàng đen kịt ở mép. Trả về [trái, trên, phải, dưới] hoặc null. */
function pictureBox(px, w, h) {
  const cols = new Array(w).fill(0), rows = new Array(h).fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4;
    if (Math.max(px[p], px[p + 1], px[p + 2]) > 20) { cols[x]++; rows[y]++; }
  }
  const lit = (a, min) => [a.findIndex(n => n > min), a.length - [...a].reverse().findIndex(n => n > min)];
  const [l, r] = lit(cols, h * .06), [t, b] = lit(rows, w * .06);
  return l < 0 || t < 0 ? null : [l, t, r, b];
}

/**
 * Phóng video cho vùng có hình vừa khít khung: nhiều bài quay qua Meet có dải đen nằm sẵn bên phải và phía dưới.
 * shortcut: chỉ xét 3 khung hình xem trước của YouTube, cần xem lại nếu có video đổi cỡ hình giữa chừng.
 */
async function fitVideo(id) {
  const css = {}, poster = $('playerPoster').style;
  try {
    const boxes = await Promise.all([1, 2, 3].map(async n => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(id) + '/hq' + n + '.jpg';
      await im.decode();
      const c = document.createElement('canvas'), g = c.getContext('2d');
      c.width = 480; c.height = 360;
      g.drawImage(im, 0, 0, 480, 360);
      return pictureBox(g.getImageData(0, 0, 480, 360).data, 480, 360);
    }));
    const ok = boxes.filter(Boolean), edge = (k, f) => f(...ok.map(b => b[k]));
    const l = edge(0, Math.min), t = edge(1, Math.min), w = edge(2, Math.max) - l, h = edge(3, Math.max) - t;
    if (w > 160 && h > 160) { // nhỏ hơn nữa thì không tin được, giữ nguyên khung mặc định
      const full = h > 350 ? w : 480; // video đứng: hình chạm mép trên dưới chứ không chạm hai bên
      css['--fw'] = full / w; css['--fh'] = full / h;
      css['--dx'] = (l + w / 2 - 240) / full; css['--dy'] = (t + h / 2 - 180) / full;
      css['--ar'] = Math.min(2, Math.max(4 / 3, w / h));
      css.size = 48000 / w + '% ' + 36000 / h + '%';
      css.pos = (w < 480 ? l / (480 - w) * 100 : 50) + '% ' + (h < 360 ? t / (360 - h) * 100 : 50) + '%';
    }
  } catch (e) { /* không tải được ảnh: giữ khung mặc định, hình nhỏ hơn nhưng không mất góc nào */ }
  if (!currentVideo || currentVideo.youtubeId !== id) return;
  ['--fw', '--fh', '--dx', '--dy', '--ar'].forEach(k => $('playerFrame').style.setProperty(k, css[k] ?? ''));
  poster.backgroundSize = css.size || ''; poster.backgroundPosition = css.pos || '';
}

function setPlayingState(state) {
  const f = $('playerFrame'), playing = state === 1;
  if (playing) f.classList.add('is-started');
  if (state === 0) f.classList.remove('is-started'); // hiện lại ảnh bìa, che video gợi ý
  f.classList.toggle('is-playing', playing);
  f.classList.toggle('is-buffering', state === 3);
  $('ctlPlay').innerHTML = playing ? ICON.pause : ICON.play;
  $('ctlPlay').setAttribute('aria-label', playing ? 'Tạm dừng' : 'Phát');
  wakeControls();
}

function togglePlay() {
  if (!currentUser || !player || typeof player.getPlayerState !== 'function') return;
  if (player.getPlayerState() === 1) player.pauseVideo(); else player.playVideo();
}

/** Cảm ứng: chạm lần đầu để hiện thanh điều khiển, chạm nữa mới dừng. */
let shieldTouch = false;
function shieldTap() {
  const f = $('playerFrame');
  if (shieldTouch && f.classList.contains('is-playing') && f.classList.contains('idle')) { wakeControls(); return; }
  togglePlay();
}

function back10() { if (player && player.seekTo) { player.seekTo(Math.max(0, player.getCurrentTime() - 10), true); wakeControls(); } }

let seekDrag = false;
function seekTarget(v) { const t = Number(v) / 1000 * videoDuration; return canSkip() ? t : Math.min(t, maxTimeViewed); }
function seekPreview(v) { seekDrag = true; drawControls(seekTarget(v), videoDuration); wakeControls(); }
function seekFromBar(v) {
  seekDrag = false;
  if (!player || !videoDuration) return;
  const t = seekTarget(v);
  if (t < Number(v) / 1000 * videoDuration - 1) toast('Chỉ tua đến đoạn bạn đã xem. Hoàn thành bài kiểm tra để tua tự do.');
  player.seekTo(t, true);
  updateControls(t, videoDuration);
}

function updateControls(cur, dur) {
  if (!dur || seekDrag) return;
  $('ctlSeek').value = String(Math.round(cur / dur * 1000));
  drawControls(cur, dur);
}
function drawControls(cur, dur) {
  if (!dur) return;
  $('ctlPlayed').style.width = Math.min(100, cur / dur * 100) + '%';
  $('ctlWatched').style.width = (canSkip() ? 100 : Math.min(100, maxTimeViewed / dur * 100)) + '%';
  $('ctlTime').textContent = fmt(cur);
  $('ctlDur').textContent = fmt(dur);
}

function toggleMute() {
  if (!player || typeof player.isMuted !== 'function') return;
  const mute = !player.isMuted();
  if (mute) player.mute(); else player.unMute();
  $('ctlMute').innerHTML = mute ? ICON.muted : ICON.vol;
}

function setSpeed(v) { if (player && player.setPlaybackRate) player.setPlaybackRate(Number(v)); }

function toggleFullscreen() {
  const f = $('playerFrame');
  if (document.fullscreenElement || document.webkitFullscreenElement) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
  const go = f.requestFullscreen || f.webkitRequestFullscreen;
  if (go && !f.classList.contains('fake-full')) {
    Promise.resolve(go.call(f)).then(() => screen.orientation.lock('landscape')).catch(() => {}); // máy tính không xoay được màn hình: bỏ qua
    return;
  }
  document.body.classList.toggle('no-scroll', f.classList.toggle('fake-full')); // iPhone không cho phóng to phần tử: tự phủ kín màn hình
}

let idleTimer = null;
function wakeControls() {
  const f = $('playerFrame');
  f.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => f.classList.add('idle'), 2800);
}

window.addEventListener('DOMContentLoaded', () => {
  $('ctlPlay').innerHTML = ICON.play; $('ctlMute').innerHTML = ICON.vol; $('ctlFull').innerHTML = ICON.full;
  $('playerShield').addEventListener('pointerdown', e => { shieldTouch = e.pointerType !== 'mouse'; });
  $('playerFrame').addEventListener('pointermove', e => { if (e.pointerType === 'mouse') wakeControls(); });
  $('playerControls').addEventListener('pointerdown', wakeControls);
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('playerFrame').classList.contains('fake-full')) toggleFullscreen();
  if (!currentUser || document.querySelector('dialog[open]')) return;
  if (['input', 'textarea', 'select', 'button'].includes((e.target.tagName || '').toLowerCase())) return;
  if (e.code === 'Space' || e.key === 'k') { e.preventDefault(); togglePlay(); }
});

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgressNow(false); });

/* ================= THI TRẮC NGHIỆM ================= */

const EXAM_UI = {
  MODUL: { q: 'moduleQuestions', r: 'moduleResult', p: 'moduleProgress', b: 'btnSubmitModule', bar: 'moduleBar' },
  FINAL: { q: 'finalQuestions', r: 'finalResult', p: 'finalProgress', b: 'btnSubmitFinal', bar: 'finalBar' }
};

function requireLogin() { if (currentUser) return true; focusLogin(); toast('Đăng nhập để làm bài kiểm tra.', true); return false; }

/* Kiểm tra sau bài học: trang riêng #kiem-tra/<mã bài> */
let moduleAllowed = '';   // mã bài được phép mở bài kiểm tra (đã xem hết video)
let moduleVideo = null;

function startModuleExam() {
  if (!requireLogin() || !currentVideo) return;
  if (player && player.pauseVideo) { try { player.pauseVideo(); } catch (e) {} }
  saveProgressNow(false);
  moduleAllowed = currentVideo.id;
  location.hash = '#kiem-tra/' + encodeURIComponent(currentVideo.id);
}

function resetModulePage() {
  ['moduleBlocked', 'moduleResult', 'moduleAfter', 'moduleBar'].forEach(id => { $(id).hidden = true; });
  $('moduleQuestions').innerHTML = '';
  $('moduleProgress').textContent = '';
}

async function openModulePage(videoId) {
  if (currentExam && currentExam.type === 'MODUL' && moduleVideo && moduleVideo.id === videoId) return; // đang làm dở
  resetModulePage();
  $('moduleLesson').textContent = '';
  $('moduleSub').textContent = '';
  if (!authReady) { $('moduleQuestions').innerHTML = '<div class="loading"><div class="spinner"></div>Đang kiểm tra đăng nhập…</div>'; return; }
  if (!currentUser) { sessionStorage.setItem(LS_RETURN, location.hash); location.hash = '#dang-nhap'; toast('Đăng nhập để làm bài kiểm tra.'); return; }
  if (!videoList.length) { $('moduleQuestions').innerHTML = loadingHtml(); await loadCourseVideos(); if (location.hash.indexOf('#kiem-tra/') !== 0) return; }
  const v = videoList.find(x => x.id === videoId);
  if (!v) { $('moduleBlocked').hidden = false; $('moduleQuestions').innerHTML = ''; $('moduleBlockedText').textContent = 'Không tìm thấy bài học này.'; return; }
  moduleVideo = v;
  const idx = videoList.indexOf(v);
  $('moduleLesson').textContent = 'Bài ' + (idx + 1) + ': ' + v.title;
  if (restoreExam('MODUL', v.id)) return;
  if (!(currentUser.isAdmin || v.completed || moduleAllowed === v.id)) {
    $('moduleQuestions').innerHTML = '';
    $('moduleBlocked').hidden = false;
    $('moduleBlockedText').textContent = 'Bạn cần xem hết video của bài này trước khi làm bài kiểm tra.';
    if (!currentVideo || currentVideo.id !== v.id) selectVideo(v, true);
    return;
  }
  beginModuleExam();
}

async function beginModuleExam() {
  if (!moduleVideo) return;
  resetModulePage();
  $('moduleQuestions').innerHTML = loadingHtml();
  window.scrollTo(0, 0);
  try {
    const res = await api('getModuleExam', token, moduleVideo.id);
    showExam(res, 'MODUL', moduleVideo.id);
  } catch (e) { $('moduleQuestions').innerHTML = '<p class="notice">' + esc(e.message) + '</p>'; }
}

function goNextLessonFromExam() {
  const i = moduleVideo ? videoList.indexOf(moduleVideo) : -1;
  location.hash = '';
  if (i >= 0 && i < videoList.length - 1) setTimeout(() => selectVideo(videoList[i + 1]), 50);
}

/* Thi hết môn: trang riêng */
function startFinalExam() {
  if (!currentUser) sessionStorage.setItem(LS_RETURN, '#thi-het-mon');
  location.hash = '#thi-het-mon';
}

function resetFinalPage() {
  $('finalIntro').hidden = false;
  $('finalResult').hidden = true;
  $('finalAfter').hidden = true;
  $('finalQuestions').innerHTML = '';
  $('finalBar').hidden = true;
  $('finalSub').textContent = 'Tổng hợp các chủ đề của khóa học.' + (currentUser ? ' Thí sinh: ' + currentUser.fullName + '.' : '');
  const b = $('btnStartFinal'); b.disabled = false; b.textContent = 'Bắt đầu làm bài';
}

async function beginFinalExam() {
  if (!requireLogin()) return;
  resetFinalPage();
  $('finalIntro').hidden = true;
  $('finalQuestions').innerHTML = loadingHtml();
  window.scrollTo(0, 0);
  try {
    const res = await api('getFinalExam', token);
    showExam(res, 'FINAL', '');
  } catch (e) { $('finalQuestions').innerHTML = '<p class="notice">' + esc(e.message) + '</p>'; $('finalIntro').hidden = false; }
}

function leaveFinal() { location.hash = ''; return false; }
function submitFinal() { submitAnswers('FINAL'); }

function loadingHtml() { return '<div class="loading"><div class="spinner"></div>Đang tạo đề ngẫu nhiên từ ngân hàng câu hỏi…</div>'; }

/* Bài đang làm lưu trên thiết bị (đề không kèm đáp án), để tải lại trang không mất bài */
const DRAFT_TTL = 6 * 3600 * 1000; // bằng thời hạn giữ đề trên máy chủ (CONFIG.TTL)
function clearDraft(type) { localStorage.removeItem('hocai_draft_' + type); }
function readDraft(type, videoId) {
  try {
    const d = JSON.parse(localStorage.getItem('hocai_draft_' + type));
    return d && currentUser && d.phone === currentUser.phone && d.videoId === videoId && Date.now() - d.startedAt < DRAFT_TTL ? d : null;
  } catch (e) { return null; }
}
function saveDraft() {
  const x = currentExam;
  try {
    localStorage.setItem('hocai_draft_' + x.type, JSON.stringify({ phone: currentUser.phone, videoId: x.videoId, startedAt: x.startedAt, res: x.res, answers: collectAnswers(x) }));
    x.saved = true;
  } catch (e) { x.saved = false; } // trình duyệt chặn lưu trữ: vẫn hỏi lại khi rời trang
}
function restoreExam(type, videoId) {
  const d = readDraft(type, videoId);
  if (!d) return false;
  if (type === 'MODUL') moduleAllowed = videoId;
  showExam(d.res, type, videoId, d.startedAt);
  d.res.questions.forEach((q, qi) => {
    const r = document.querySelector('input[name="q_' + type + '_' + qi + '"][value="' + Number(d.answers[q.quizId]) + '"]');
    if (r) r.checked = true;
  });
  updateExamProgress();
  toast('Đã mở lại bài đang làm dở.');
  return true;
}
function collectAnswers(exam) {
  const answers = {};
  exam.questions.forEach((q, qi) => {
    const c = document.querySelector('input[name="q_' + exam.type + '_' + qi + '"]:checked');
    if (c) answers[q.quizId] = Number(c.value);
  });
  return answers;
}

function showExam(res, type, videoId, startedAt) {
  const ui = EXAM_UI[type], box = $(ui.q);
  if (!res.success) { box.innerHTML = '<p class="notice">' + esc(res.message) + '</p>'; $(ui.b).hidden = true; return; }
  const need = type === 'MODUL' ? Math.min(7, Math.ceil(res.totalQuestions * 0.7)) : Math.min(20, Math.ceil(res.totalQuestions * 2 / 3));
  currentExam = { id: res.examId, type: type, questions: res.questions, need: need, res: res, videoId: videoId, startedAt: startedAt || Date.now() };
  $(ui.bar).hidden = false;
  const b = $(ui.b); b.hidden = false; b.disabled = false; b.textContent = 'Nộp bài';
  const sub = res.totalQuestions + ' câu, đạt từ ' + need + ' câu đúng' + (type === 'FINAL' ? '. Không giới hạn thời gian.' : '.');
  if (type === 'FINAL') $('finalSub').textContent = sub; else $('moduleSub').textContent = sub;
  box.innerHTML = res.questions.map((q, qi) =>
    '<div class="question" id="box_' + type + '_' + qi + '" role="group" aria-label="Câu ' + (qi + 1) + '"><h3><span>Câu ' + (qi + 1) + '</span>' + esc(q.question) + '</h3>' +
    q.options.map((t, oi) => '<label class="option" id="lbl_' + type + '_' + qi + '_' + oi + '"><input type="radio" name="q_' + type + '_' + qi + '" value="' + oi + '"><span class="key">' +
      String.fromCharCode(65 + oi) + '</span><span>' + esc(t) + '</span></label>').join('') +
    '<div class="explain" id="exp_' + type + '_' + qi + '" hidden></div></div>').join('');
  box.onchange = updateExamProgress;
  updateExamProgress();
}

function updateExamProgress() {
  if (!currentExam) return;
  const t = currentExam.type;
  const done = Object.keys(collectAnswers(currentExam)).length;
  saveDraft();
  $(EXAM_UI[t].p).textContent = 'Đã trả lời ' + done + ' / ' + currentExam.questions.length;
}

async function submitAnswers(type) {
  if (!currentExam || (type && currentExam.type !== type)) return;
  const exam = currentExam, t = exam.type, ui = EXAM_UI[t];
  const answers = collectAnswers(exam);
  const unanswered = exam.questions.length - Object.keys(answers).length;
  if (unanswered && !confirm('Còn ' + unanswered + ' câu chưa trả lời. Vẫn nộp bài?')) return;

  await withBusy(ui.b, 'Đang chấm', async () => {
    let r;
    try { r = await api('submitExam', token, exam.id, answers); }
    catch (e) {
      if (e.code === 'EXAM_EXPIRED') { // đề không còn dùng được: bỏ bản lưu, cho làm đề mới
        clearDraft(t); currentExam = null;
        if (t === 'FINAL') resetFinalPage(); else beginModuleExam();
      }
      throw e;
    }
    clearDraft(t);
    currentExam = null;
    $(ui.b).hidden = true;
    $(ui.p).textContent = 'Lần làm bài thứ ' + r.attempt;
    const res = $(ui.r);
    res.hidden = false;
    res.className = 'exam-result ' + (r.passed ? 'pass' : 'fail');
    res.innerHTML = '<div class="exam-score">' + r.correctCount + '/' + r.total + '</div><div><h3>' +
      (r.passed ? (t === 'FINAL' ? 'Chúc mừng, bạn đã đạt bài thi hết môn' : 'Chúc mừng, bạn đã hoàn thành bài học') : 'Chưa đạt yêu cầu') + '</h3><p>' +
      r.score + ' điểm trên thang 10. ' + (r.passed ? '' : 'Cần từ ' + r.need + ' câu đúng. ' + (t === 'FINAL' ? 'Ôn lại các bài học rồi thi lại.' : 'Xem lại video rồi làm lại bài kiểm tra.')) + '</p></div>';

    if (t === 'MODUL' && moduleVideo) {
      const v = moduleVideo;
      if (r.passed) { v.completed = true; v.resumeTime = 0; }
      else if (!currentUser.isAdmin && !v.completed) {
        moduleAllowed = '';
        if (currentVideo === v) { maxTimeViewed = 0; if (player && player.seekTo) { try { player.seekTo(0, true); player.pauseVideo(); } catch (e) {} } }
      }
      renderPath(); updateRing(); if (currentVideo === v) { updateExamButton(); setWatch(0, videoDuration); }
      const last = videoList.indexOf(v) >= videoList.length - 1;
      $('moduleAfter').hidden = false;
      $('btnModuleNext').hidden = !r.passed || last;
      $('btnModuleRetry').hidden = !(r.passed || currentUser.isAdmin || v.completed);
      $('btnModuleBack').textContent = r.passed ? 'Về trang học' : 'Xem lại video';
      setTimeout(() => { $('moduleBar').hidden = true; }, 2500);
    }
    if (t === 'FINAL') { $('finalAfter').hidden = false; setTimeout(() => { $('finalBar').hidden = true; }, 2500); }
    exam.questions.forEach((q, qi) => {
      const fb = r.detailedFeedback[q.quizId];
      if (!fb) return;
      $('box_' + t + '_' + qi).classList.add(fb.isRight ? 'is-correct' : 'is-wrong');
      if (!fb.isRight && fb.userSelected >= 0) { const w = $('lbl_' + t + '_' + qi + '_' + fb.userSelected); if (w) w.classList.add('opt-wrong'); }
      const ok = $('lbl_' + t + '_' + qi + '_' + fb.correctIndex); if (ok) ok.classList.add('opt-correct');
      document.querySelectorAll('input[name="q_' + t + '_' + qi + '"]').forEach(i => i.disabled = true);
      if (fb.explanation) { const ex = $('exp_' + t + '_' + qi); ex.hidden = false; ex.innerHTML = '<b>Giải thích:</b> ' + esc(fb.explanation); }
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

/* ================= BẢNG XẾP HẠNG & QUẢN TRỊ ================= */

async function openLeaderboard() {
  try {
    const data = await api('getLeaderboard', token);
    $('leaderboardList').innerHTML = data.length ? data.map((u, i) =>
      '<li><span class="rank">' + (i + 1) + '</span><span class="lb-name"><b>' + esc(u.fullName) + '</b><span>' + esc(u.unit) + '</span></span><span class="lb-count">' + u.completedCount + ' bài</span></li>').join('')
      : '<li class="muted">Chưa có học viên hoàn thành bài học.</li>';
    openDialog('leaderboardDialog');
  } catch (e) { toast(e.message, true); }
}

async function openAdmin(keepOpen) {
  try {
    adminCache = await api('getAdminData', token);
    renderAdminResults();
    renderAdminUsers();
    renderAdminVideos(adminCache.videos);
    if (!keepOpen) { adminTab('results'); openDialog('adminDialog'); }
  } catch (e) { toast(e.message, true); }
}

function renderAdminUsers(flashPhone) {
  if (!adminCache) return;
  const f = ($('userFilter').value || '').toLowerCase().trim();
  const rows = adminCache.users.filter(u => !f || (u.fullName + ' ' + u.phone + ' ' + u.unit + ' ' + u.email).toLowerCase().includes(f));
  $('adminUserCount').textContent = (f ? rows.length + ' / ' : '') + adminCache.users.length + ' học viên đã đăng ký';
  const tb = $('adminUserBody');
  tb.innerHTML = '';
  if (!rows.length) { tb.innerHTML = '<tr><td colspan="7" class="muted">Không có học viên phù hợp.</td></tr>'; return; }
  rows.forEach(u => {
    const tr = document.createElement('tr');
    if (u.phone === flashPhone) tr.className = 'row-flash';
    tr.innerHTML = '<td><b>' + esc(u.fullName) + '</b></td><td>' + esc(u.phone) + '</td><td>' + esc(u.unit) + '</td><td>' + esc(u.email) + '</td><td>' + esc(u.registerDate) + '</td><td>' + esc(u.totalStudyTime) + '</td><td><div class="row-actions"></div></td>';
    const act = tr.querySelector('.row-actions');
    act.appendChild(btnEl('Sửa thông tin', 'btn btn-quiet btn-sm', () => openUserEdit(u)));
    if (!(currentUser && u.phone === currentUser.phone)) act.appendChild(btnEl('Xoá', 'btn btn-danger btn-sm', () => deleteAdminUser(u)));
    tb.appendChild(tr);
  });
}

function openUserEdit(u) {
  $('uePhone').value = u.phone; $('ueName').value = u.fullName; $('ueUnit').value = u.unit; $('ueEmail').value = u.email || '';
  $('userEditForm').hidden = false;
  $('userEditForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => $('ueName').focus(), 200);
}

async function deleteAdminUser(u) {
  if (!confirm('Xoá học viên "' + u.fullName + '" (' + u.phone + ')?\n\nHồ sơ và tiến độ học sẽ bị xoá vĩnh viễn. Nhật ký thi vẫn được giữ lại.')) return;
  try {
    await api('adminDeleteUser', token, u.phone);
    adminCache.users = adminCache.users.filter(x => x.phone !== u.phone);
    if ($('uePhone').value === u.phone) closeUserEdit();
    renderAdminUsers();
    toast('Đã xoá học viên ' + u.fullName + '.');
  } catch (e) {
    toast(e.code === 'BAD_ACTION' ? 'Máy chủ chưa được cập nhật chức năng xoá.' : e.message, true);
  }
}

/* ---------- Tra cứu điểm theo danh sách số điện thoại ---------- */
let lookupData = null;

function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (/^84\d{9}$/.test(d)) d = '0' + d.slice(2);
  if (d.length === 9) d = '0' + d;
  return d;
}

async function runLookup() {
  const raw = $('lookupPhones').value;
  const phones = [];
  raw.split(/[;,\n\r\t ]+/).map(normPhone).filter(Boolean).forEach(p => { if (!phones.includes(p)) phones.push(p); });
  if (!phones.length) { toast('Nhập ít nhất một số điện thoại.', true); return; }
  await withBusy('btnLookup', 'Đang tải', async () => {
    const m = await api('getMasterMatrix', token);
    const byPhone = {};
    (m.rows || []).forEach(r => { byPhone[normPhone(r.phone)] = r; });
    const rows = phones.map((p, i) => {
      const r = byPhone[p];
      return r ? { stt: i + 1, phone: p, fullName: r.fullName, studied: r.studiedCount === undefined ? '' : r.studiedCount, firstStudy: r.firstStudy || '', scores: r.moduleScores, final: r.finalScore, found: true }
               : { stt: i + 1, phone: p, fullName: 'Không tìm thấy tài khoản', studied: '', firstStudy: '', scores: m.moduleHeaders.map(() => ''), final: '', found: false };
    });
    lookupData = { headers: m.moduleHeaders, rows: rows };
    renderLookup();
  });
}

function renderLookup() {
  const d = lookupData;
  if (!d) return;
  $('lookupHead').innerHTML = '<tr><th>STT</th><th>Số điện thoại</th><th>Họ tên</th><th class="score" title="Số bài đã mở xem video">Đã học</th><th class="score">Ngày học đầu tiên</th>' +
    d.headers.map((id, i) => '<th class="score" title="' + esc(id) + '">Bài ' + (i + 1) + '</th>').join('') + '<th class="score">Thi cuối kỳ</th></tr>';
  $('lookupBody').innerHTML = d.rows.map(r => '<tr' + (r.found ? '' : ' class="not-found"') + '><td>' + r.stt + '</td><td>' + esc(r.phone) + '</td><td><b>' + esc(r.fullName) + '</b></td><td class="score">' + (r.studied === '' ? '' : esc(r.studied) + '/' + d.headers.length) + '</td><td class="score">' + esc(r.firstStudy) + '</td>' +
    r.scores.map(s => '<td class="score">' + esc(s) + '</td>').join('') + '<td class="score"><b>' + esc(r.final) + '</b></td></tr>').join('');
  const miss = d.rows.filter(r => !r.found).length;
  $('lookupSummary').textContent = d.rows.length + ' số điện thoại' + (miss ? ', ' + miss + ' số không có trong danh sách học viên' : '') + '.';
  $('btnLookupExport').disabled = false;
}

/** Nạp thư viện SheetJS khi cần để xuất tệp .xlsx thật. */
function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    sc.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('Không tải được thư viện Excel.'));
    sc.onerror = () => reject(new Error('Không tải được thư viện Excel.'));
    document.head.appendChild(sc);
  });
}

async function exportLookupExcel() {
  const d = lookupData;
  if (!d || !d.rows.length) return;
  const header = ['STT', 'Số điện thoại', 'Họ tên', 'Đã học (số bài)', 'Ngày học đầu tiên'].concat(d.headers.map((id, i) => 'Bài ' + (i + 1)), ['Thi cuối kỳ']);
  const data = d.rows.map(r => [r.stt, r.phone, r.found ? r.fullName : '(không tìm thấy)', r.studied === '' ? '' : Number(r.studied), r.firstStudy].concat(r.scores.map(s => s === '' ? '' : Number(s)), [r.final === '' ? '' : Number(r.final)]));
  const name = 'Diem_hoc_vien_' + new Date().toISOString().slice(0, 10);
  await withBusy('btnLookupExport', 'Đang xuất', async () => {
    try {
      const X = await loadSheetJS();
      const ws = X.utils.aoa_to_sheet([header].concat(data));
      data.forEach((row, i) => { const c = ws[X.utils.encode_cell({ r: i + 1, c: 1 })]; if (c) { c.t = 's'; c.v = String(row[1]); } }); // giữ số 0 đầu
      ws['!cols'] = [{ wch: 5 }, { wch: 13 }, { wch: 28 }, { wch: 14 }, { wch: 17 }].concat(d.headers.map(() => ({ wch: 7 })), [{ wch: 11 }]);
      const wb = X.utils.book_new();
      X.utils.book_append_sheet(wb, ws, 'Bảng điểm');
      X.writeFile(wb, name + '.xlsx');
    } catch (e) {
      // Dự phòng: CSV mở được bằng Excel
      const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const lines = [header.map(q).join(',')].concat(data.map(r => r.map((v, i) => i === 1 ? q('\'' + v) : q(v)).join(',')));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }));
      a.download = name + '.csv'; document.body.appendChild(a); a.click(); a.remove();
      toast('Đã xuất dạng CSV (mở được bằng Excel).');
      return;
    }
    toast('Đã xuất bảng điểm ' + d.rows.length + ' học viên.');
  });
}

function closeUserEdit() { $('userEditForm').hidden = true; }

async function saveAdminUser() {
  const phone = $('uePhone').value;
  const data = { fullName: $('ueName').value.trim(), unit: $('ueUnit').value.trim(), email: $('ueEmail').value.trim() };
  if (!data.fullName || !data.unit) { toast('Điền họ tên và đơn vị công tác.', true); return; }
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) { toast('Email không hợp lệ.', true); $('ueEmail').focus(); return; }
  await withBusy('btnSaveUser', 'Đang lưu', async () => {
    let r;
    try { r = await api('adminUpdateUser', token, phone, data); }
    catch (e) { if (e.code === 'BAD_ACTION') throw new Error('Máy chủ chưa được cập nhật chức năng này.'); throw e; }
    const u = adminCache.users.find(x => x.phone === r.phone);
    if (u) Object.assign(u, { fullName: r.fullName, unit: r.unit, email: r.email });
    if (currentUser && currentUser.phone === r.phone) { Object.assign(currentUser, { fullName: r.fullName, unit: r.unit, email: r.email }); renderUserChip(); }
    closeUserEdit();
    renderAdminUsers(r.phone);
    toast('Đã lưu thông tin của ' + r.fullName + '.');
  });
}

function adminTab(name) {
  document.querySelectorAll('#adminDialog .tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  ['results', 'videos', 'users', 'lookup'].forEach(n => { $('tab-' + n).hidden = n !== name; });
  if (name === 'lookup') setTimeout(() => $('lookupPhones').focus(), 50);
}

function renderAdminResults() {
  if (!adminCache) return;
  const f = ($('resultFilter').value || '').toLowerCase().trim();
  const rows = adminCache.results.filter(r => !f || (r.fullName + ' ' + r.phone + ' ' + r.unit + ' ' + r.videoId + ' ' + r.examType).toLowerCase().includes(f));
  $('adminResultsBody').innerHTML = rows.length ? rows.map(r =>
    '<tr><td><b>' + esc(r.fullName) + '</b></td><td>' + esc(r.phone) + '</td><td>' + esc(r.unit) + '</td>' +
    '<td><span class="pill ' + (r.examType === 'FINAL' ? 'pill-final">Hết môn' : 'pill-mod">Bài học') + '</span></td>' +
    '<td>' + esc(r.videoId === 'TOAN_KHOA' ? '' : r.videoId) + '</td><td>' + esc(r.attempt) + '</td><td>' + esc(r.correctCount) + '/' + esc(r.totalQuestions) + '</td>' +
    '<td><b>' + esc(r.score) + '</b></td><td><span class="pill ' + (r.status === 'ĐẠT' ? 'pill-pass">Đạt' : 'pill-fail">Chưa đạt') + '</span></td><td>' + esc(r.examTime) + '</td></tr>').join('')
    : '<tr><td colspan="10" class="muted">Chưa có kết quả thi.</td></tr>';
}

function renderAdminVideos(list) {
  const tb = $('adminVideoBody');
  tb.innerHTML = '';
  list.forEach(v => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>' + esc(v.order) + '</td><td><code>' + esc(v.id) + '</code></td><td>' + esc(v.category) + '</td><td><b>' + esc(v.title) + '</b>' +
      (v.active ? '' : ' <span class="pill pill-hidden">Đang ẩn</span>') + '</td><td><code>' + esc(v.youtubeKey) + '</code></td><td><div class="row-actions"></div></td>';
    const act = tr.querySelector('.row-actions');
    const edit = btnEl('Sửa', 'btn btn-quiet btn-sm', () => {
      $('adminVideoId').value = v.id; $('adminVideoCat').value = v.category; $('adminVideoTitle').value = v.title;
      $('adminVideoKey').value = v.youtubeKey; $('adminVideoOrder').value = v.order;
      $('adminVideoEditing').innerHTML = 'Đang sửa bài ' + esc(v.id) + '. <a href="#" onclick="clearVideoForm();return false;">Thêm bài mới thay vì sửa</a>';
      $('btnAdminSave').textContent = 'Lưu thay đổi';
      $('adminVideoTitle').focus();
    });
    const del = btnEl('Xóa', 'btn btn-danger btn-sm', () => deleteVideo(v));
    act.append(edit, del);
    tb.appendChild(tr);
  });
}

function clearVideoForm() {
  ['adminVideoId', 'adminVideoCat', 'adminVideoTitle', 'adminVideoKey'].forEach(id => $(id).value = '');
  $('adminVideoOrder').value = (adminCache ? adminCache.videos.length : 0) + 1;
  $('adminVideoEditing').textContent = '';
  $('btnAdminSave').textContent = 'Lưu bài học';
}

async function saveAdminVideo() {
  const video = { id: $('adminVideoId').value, title: $('adminVideoTitle').value.trim(), category: $('adminVideoCat').value.trim(), youtubeKey: $('adminVideoKey').value.trim(), order: $('adminVideoOrder').value };
  if (!video.title || !video.youtubeKey) { toast('Điền tên bài học và link YouTube.', true); return; }
  await withBusy('btnAdminSave', 'Đang lưu', async () => {
    const r = await api('saveVideoAdmin', token, video);
    toast(r.created ? 'Đã thêm bài học ' + r.id + '.' : 'Đã lưu thay đổi bài ' + r.id + '.');
    await openAdmin(true);
    clearVideoForm();
    currentVideo = null;
    loadCourseVideos();
  });
}

async function deleteVideo(v) {
  if (!confirm('Xóa bài học "' + v.title + '"? Thao tác này không hoàn tác được.')) return;
  try { await api('deleteVideoAdmin', token, v.id); toast('Đã xóa bài học.'); await openAdmin(true); currentVideo = null; loadCourseVideos(); }
  catch (e) { toast(e.message, true); }
}

async function exportMasterExcel() {
  await withBusy('btnMasterExport', 'Đang xuất', async () => {
    const m = await api('getMasterMatrix', token);
    if (!m || !m.rows || !m.rows.length) { toast('Chưa có học viên để xuất bảng điểm.', true); return; }
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const headers = ['STT', 'Số điện thoại', 'Họ và tên', 'Đơn vị', 'Đã học (số bài)', 'Ngày học đầu tiên'].concat(m.moduleHeaders.map(id => 'Điểm ' + id), ['Điểm thi hết môn', 'Ngày đăng ký', 'Thời gian thi hết môn']);
    const lines = [headers.map(q).join(',')];
    m.rows.forEach(r => lines.push([r.stt, q('\'' + r.phone), q(r.fullName), q(r.unit), r.studiedCount === undefined ? '""' : r.studiedCount, q(r.firstStudy || '')].concat(r.moduleScores.map(s => s === '' ? '""' : s), [r.finalScore === '' ? '""' : r.finalScore, q(r.firstLogin), q(r.finalExamTime)]).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }));
    a.download = 'Bang_Diem_Tong_Hop_AI_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Đã xuất bảng điểm của ' + m.rows.length + ' học viên.');
  });
}

/* ================= TIỆN ÍCH ================= */

function openDialog(id) {
  const d = $(id);
  if (d.open) return;
  if (typeof d.showModal === 'function') { d.showModal(); return; }
  // Trình duyệt cũ (iOS < 15.4…): hiển thị thủ công
  d.classList.add('sheet-fallback'); d.setAttribute('open', '');
  let bd = $('dialogBackdrop');
  if (!bd) { bd = document.createElement('div'); bd.id = 'dialogBackdrop'; bd.className = 'dialog-backdrop'; document.body.appendChild(bd); }
  bd.hidden = false; bd.onclick = () => closeDialog(id);
}
function closeDialog(id) {
  const d = $(id);
  if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
  const bd = $('dialogBackdrop'); if (bd) bd.hidden = true;
}
async function withBusy(id, text, fn) {
  const b = $(id), old = b.textContent;
  b.disabled = true; b.textContent = text + '…';
  try { await fn(); }
  catch (e) { toast(e.message, true); }
  finally { b.disabled = false; b.textContent = old; }
}
let toastTimer = null;
function toast(text, isErr) {
  const t = $('toast');
  t.textContent = text; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}
function btnEl(text, cls, onClick) { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = onClick; return b; }
function initials(name) { const p = String(name || '').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/); return ((p.length > 1 ? p[p.length - 2][0] : '') + (p[p.length - 1] || '?')[0]).toUpperCase(); }
function $(id) { return document.getElementById(id); }
function fmt(n) { n = Math.floor(Number(n) || 0); return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ================= MỞ NGOÀI ZALO & BIỂU TƯỢNG MÀN HÌNH ================= */

const UA = navigator.userAgent;
const IS_ANDROID = /Android/i.test(UA);
const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1); // iPad tự nhận là Mac
const IS_MAC_SAFARI = /Macintosh/.test(UA) && /Safari/.test(UA) && !/Chrom|Edg|Firefox/.test(UA);
const IS_ZALO = /Zalo/i.test(UA) && (IS_ANDROID || IS_IOS);
const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const LS_HIDE_INSTALL = 'hocai_hide_install';
let installPrompt = null;

/** Địa chỉ đặc biệt để hệ điều hành mở trang bằng Chrome hoặc Safari thay vì trình duyệt trong Zalo. */
function outsideUrl() {
  const url = location.origin + location.pathname + location.hash;
  return IS_ANDROID
    ? url.replace(/^https?:/, 'intent:') + '#Intent;scheme=https;action=android.intent.action.VIEW;package=com.android.chrome;end'
    : 'x-safari-' + url;
}
function openOutside() { location.href = outsideUrl(); }

async function copyPageLink(btn) {
  try { await navigator.clipboard.writeText(location.origin + location.pathname); btn.textContent = 'Đã chép, dán vào trình duyệt để mở'; }
  catch (e) { btn.textContent = 'Không chép được, hãy dùng dấu ⋯ của Zalo'; }
}

async function installApp() {
  if (IS_ZALO) { openDialog('zaloDialog'); return; }
  if (!installPrompt) { // iPhone, Safari và trình duyệt chưa sẵn sàng: chỉ thêm được bằng tay
    const guide = IS_IOS ? 'installIos' : IS_ANDROID ? 'installAndroid' : IS_MAC_SAFARI ? 'installMac' : 'installDesktop';
    $('installWhy').hidden = !(IS_IOS || IS_ANDROID);
    $('installWhy').textContent = !IS_IOS ? 'Trình duyệt chưa sẵn sàng cài bằng một nút. Đợi khoảng nửa phút, nút "Cài ngay" có thể hiện ra ở đây, hoặc làm theo 3 bước sau.'
      : /CriOS|FxiOS|EdgiOS|FBA[NV]|Messenger|Instagram/.test(UA) ? 'Hãy mở trang này bằng Safari, rồi làm theo 3 bước sau.'
      : 'iPhone không cho trang web tự cài. Bạn làm 3 bước này một lần, mất chưa đến nửa phút.';
    $('btnInstallNow').hidden = true;
    document.querySelectorAll('#installDialog .steps').forEach(o => { o.hidden = o.id !== guide; });
    openDialog('installDialog');
    return;
  }
  const p = installPrompt;
  if ($('installDialog').open) closeDialog('installDialog');
  installPrompt = null; // mỗi lời mời chỉ dùng được một lần
  p.prompt();
  if ((await p.userChoice).outcome === 'accepted') hideInstallBar();
}
function hideInstallBar() { $('installBar').hidden = true; localStorage.setItem(LS_HIDE_INSTALL, '1'); }

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; $('btnInstallNow').hidden = false; });
window.addEventListener('appinstalled', () => { hideInstallBar(); toast('Đã thêm biểu tượng Học AI ra màn hình.'); });

window.addEventListener('DOMContentLoaded', () => {
  if (IS_ZALO) {
    if (sessionStorage.getItem('hocai_zalo_asked')) return;
    sessionStorage.setItem('hocai_zalo_asked', '1');
    openDialog('zaloDialog');
    if (IS_ANDROID) openOutside(); // iPhone chỉ cho mở ngoài khi người dùng bấm nút
    return;
  }
  if (IS_STANDALONE) return;
  $('installLink').hidden = false;
  if (IS_IOS) $('btnInstall').textContent = 'Cách thêm';
  $('installBar').hidden = !!localStorage.getItem(LS_HIDE_INSTALL);
});
