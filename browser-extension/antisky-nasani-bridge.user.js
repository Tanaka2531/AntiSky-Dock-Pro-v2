// ==UserScript==
// @name         AntiSky Nasani Auto-Report & Auto-Sync Bridge
// @namespace    https://antisky.local/
// @version      3.9.0
// @description  Tự động bốc giờ hoàn thành & trạng thái báo cáo từ NASANI đồng bộ về AntiSky 4.0 và/hoặc chỉ báo giờ trên antiSky Dock (Dynamic Island), hỗ trợ mã HĐ bắt đầu bằng số 0, widget thu gọn và tự động điền form báo cáo
// @author       AntiSky 4.0 Pro + antiSky Dock
// @match        *://projects.nasani.vn/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=projects.nasani.vn
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @connect      127.0.0.1
// @connect      antisky.local
// ==/UserScript==

(function() {
    'use strict';

    function getParam(name) {
        const hash = window.location.hash || '';
        const search = window.location.search || '';
        const full = (hash.replace(/^#/, '') + '&' + search.replace(/^\?/, '')).split('&');
        for (let item of full) {
            const [k, v] = item.split('=');
            if (k === name) return decodeURIComponent(v || '');
        }
        return null;
    }

    const reportCode = getParam('antisky_report') || getParam('report_contract') || getParam('contract_code');
    const projectPath = getParam('project_path') || '';
    const adminUrl = getParam('admin_url') || '';
    const adminUser = getParam('admin_user') || 'admin';
    const adminPass = getParam('admin_pass') || '';

    let targetMonth = null;
    let targetYear = null;
    if (projectPath) {
        const ymMatch = projectPath.replace(/\\/g, '/').match(/(20\d{2})\/(\d{1,2})\//);
        if (ymMatch) {
            targetYear = parseInt(ymMatch[1], 10);
            targetMonth = parseInt(ymMatch[2], 10);
        }
    }

    // Chế độ đồng bộ mặc định:
    // - 'both': Đồng bộ cả AntiSky 4.0 (Laragon) + antiSky Dock (Dynamic Island)
    // - 'dock_only': Chỉ báo giờ báo cáo trên antiSky Dock (dành cho máy KHÔNG cài AntiSky 4.0)
    const MODE_KEY = 'antisky_bridge_sync_mode';
    const DEFAULT_SYNC_MODE = 'both';
    let syncMode = localStorage.getItem(MODE_KEY) || DEFAULT_SYNC_MODE;

    console.log('[AntiSky Bridge v3.9] 🚀 Khởi động kết nối NASANI', { syncMode, reportCode, projectPath, targetMonth, targetYear });

    // 1. Tạo Widget trên trang NASANI (Mặc định ở chế độ Thu Gọn - Mini Pill)
    let containerEl = document.getElementById('antisky-nasani-container');
    if (!containerEl) {
        containerEl = document.createElement('div');
        containerEl.id = 'antisky-nasani-container';
        containerEl.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:9999999;font-family:ui-sans-serif,system-ui,sans-serif;font-size:12px;';

        containerEl.innerHTML = `
            <!-- Nút nổi thu gọn mặc định (Mini Pill) -->
            <div id="antisky-hud-mini" style="display:flex;align-items:center;gap:6px;background:#0d1527;border:1px solid #3fd9de;border-radius:20px;padding:6px 12px;box-shadow:0 6px 20px rgba(0,0,0,0.5),0 0 10px rgba(63,217,222,0.25);color:#3fd9de;cursor:pointer;font-weight:700;transition:all 0.2s ease;">
                <span>⚡ AntiSky Bridge</span>
                <span id="antisky-mini-badge" style="background:#3fd9de;color:#08101a;font-size:10px;padding:1px 6px;border-radius:10px;">Ready</span>
            </div>

            <!-- Khung mở rộng khi bấm vào nút (Full Panel) -->
            <div id="antisky-hud-full" style="display:none;background:#0d1527;border:1px solid #3fd9de;border-radius:10px;padding:10px 14px;box-shadow:0 8px 32px rgba(0,0,0,0.6),0 0 15px rgba(63,217,222,0.3);color:#e2e8f0;width:310px;line-height:1.4;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.1);padding-bottom:4px;">
                    <strong style="color:#3fd9de;display:flex;align-items:center;gap:4px;">⚡ AntiSky Bridge</strong>
                    <div style="display:flex;align-items:center;gap:4px;">
                        <span id="antisky-hud-code-badge" style="font-size:10px;background:rgba(63,217,222,0.15);color:#3fd9de;padding:1px 6px;border-radius:4px;">${reportCode ? 'HĐ: ' + reportCode : 'Tự Động'}</span>
                        <button id="antisky-btn-hud-collapse" style="background:transparent;color:#94a3b8;border:none;cursor:pointer;font-size:14px;padding:0 4px;" title="Thu gọn widget">−</button>
                    </div>
                </div>
                <div id="antisky-hud-info" style="font-size:11px;color:#94a3b8;margin-bottom:6px;">
                    <div>User: <b style="color:#38bdf8;">${adminUser || 'admin'}</b> | Pass: <b style="color:#facc15;">${adminPass ? '••••••••' : '(Chưa có)'}</b></div>
                    <div id="antisky-hud-target-time" style="color:#10b981;font-weight:600;">🕒 Đang quét giờ hoàn thành...</div>
                </div>
                <div style="display:flex;gap:6px;margin-bottom:6px;">
                    <button id="antisky-btn-fill-now" style="flex:1;background:linear-gradient(135deg,#00a8b5,#3fd9de);color:#08101a;border:none;padding:5px 8px;border-radius:6px;font-weight:700;font-size:11px;cursor:pointer;">⚡ Điền Form Báo Cáo</button>
                    <button id="antisky-btn-sync-time" style="background:#1e293b;color:#38bdf8;border:1px solid rgba(56,189,248,0.3);padding:5px 8px;border-radius:6px;font-size:11px;cursor:pointer;" title="Đồng bộ giờ dự kiến ngay">🔄 Bốc Giờ</button>
                </div>
                <button id="antisky-btn-mode" style="width:100%;background:rgba(255,255,255,0.06);color:#cbd5e1;border:1px solid rgba(255,255,255,0.14);padding:4px 8px;border-radius:6px;font-size:10.5px;cursor:pointer;" title="Đổi giữa chế độ Dock + AntiSky 4 và Chỉ báo giờ (không cần AntiSky 4)">${syncMode === 'dock_only' ? '⏰ Chế độ: Chỉ báo giờ (antiSky Dock)' : '🔗 Chế độ: antiSky Dock + AntiSky 4'}</button>
            </div>
        `;
        document.body.appendChild(containerEl);

        const miniEl = document.getElementById('antisky-hud-mini');
        const fullEl = document.getElementById('antisky-hud-full');

        document.getElementById('antisky-btn-hud-collapse')?.addEventListener('click', (e) => {
            e.stopPropagation();
            fullEl.style.display = 'none';
            miniEl.style.display = 'flex';
        });

        miniEl?.addEventListener('click', () => {
            miniEl.style.display = 'none';
            fullEl.style.display = 'block';
        });

        document.getElementById('antisky-btn-sync-time')?.addEventListener('click', () => extractAndSyncTimes(true));
        document.getElementById('antisky-btn-mode')?.addEventListener('click', (e) => {
            syncMode = syncMode === 'dock_only' ? 'both' : 'dock_only';
            localStorage.setItem(MODE_KEY, syncMode);
            e.currentTarget.textContent = syncMode === 'dock_only'
                ? '⏰ Chế độ: Chỉ báo giờ (antiSky Dock)'
                : '🔗 Chế độ: antiSky Dock + AntiSky 4';
            extractAndSyncTimes(true);
        });
        document.getElementById('antisky-btn-fill-now')?.addEventListener('click', () => {
            const modal = document.querySelector('.modal.show, .modal.in, #notification-modal, div[role="dialog"]');
            if (modal) {
                fillModalForm(modal);
            } else {
                findAndTriggerRow(true);
            }
        });
    }

    // 2. Gửi API đồng bộ dữ liệu song song về AntiSky_4 (Laragon) VÀ antiSky Dock (Dynamic Island cổng 21346)
    function sendSyncToAntiSky(items) {
        if (!items || items.length === 0) return;

        const antisky4Endpoints = [
            'http://localhost/AntiSky_4/index.php?action=report_schedule_sync_from_nasani',
            'http://127.0.0.1/AntiSky_4/index.php?action=report_schedule_sync_from_nasani',
            'http://localhost/index.php?action=report_schedule_sync_from_nasani',
            'http://127.0.0.1/index.php?action=report_schedule_sync_from_nasani',
            'http://antisky.local/index.php?action=report_schedule_sync_from_nasani'
        ];
        const dockEndpoints = [
            'http://127.0.0.1:21346/api/report-sync'
        ];

        const payload = JSON.stringify({ items: items });

        const postJson = (url, tag) => {
            try {
                if (typeof GM_xmlhttpRequest !== 'undefined') {
                    GM_xmlhttpRequest({
                        method: 'POST',
                        url: url,
                        headers: { 'Content-Type': 'application/json' },
                        data: payload,
                        onload: function(res) {
                            try {
                                const data = JSON.parse(res.responseText);
                                if (data.status === 'success' && (data.synced_count > 0 || tag === 'Dock')) {
                                    console.log(`[AntiSky Bridge → ${tag}] ✓ Đã đồng bộ`, data.synced_count, 'dự án!', data);
                                    const miniBadge = document.getElementById('antisky-mini-badge');
                                    if (miniBadge) {
                                        miniBadge.textContent = tag === 'Dock'
                                            ? (syncMode === 'dock_only'
                                                ? `Dock (${data.active_count ?? data.synced_count})`
                                                : `Dock+4 (${data.active_count ?? data.synced_count})`)
                                            : `Synced (${data.synced_count})`;
                                    }
                                }
                            } catch (e) {}
                        }
                    });
                } else {
                    fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: payload,
                        mode: 'cors'
                    }).then(r => r.json()).then(data => {
                        if (data.status === 'success') {
                            console.log(`[AntiSky Bridge → ${tag}] ✓ Đã đồng bộ`, data.synced_count, 'dự án!');
                        }
                    }).catch(() => {});
                }
            } catch (e) {}
        };

        if (syncMode !== 'dock_only') {
            antisky4Endpoints.forEach(url => postJson(url, 'AntiSky4'));
        }
        dockEndpoints.forEach(url => postJson(url, 'Dock'));
    }

    // 3. Tự động bốc ngày giờ hoàn thành & trạng thái báo cáo từ bảng NASANI
    let hasSynced = false;
    function parseDt(str) {
        if (!str) return '';
        const clean = str.replace(/\s+/g, ' ').trim();
        const pad = (n) => String(n).padStart(2, '0');
        let m = clean.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\s+(\d{2}:\d{2}(?::\d{2})?)/);
        if (m) {
            return `${m[1]}-${pad(m[2])}-${pad(m[3])} ` + (m[4].length === 5 ? m[4] + ':00' : m[4]);
        }
        m = clean.match(/(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)/);
        if (m) {
            return `${m[3]}-${pad(m[2])}-${pad(m[1])} ` + (m[4].length === 5 ? m[4] + ':00' : m[4]);
        }
        return '';
    }

    function getNasaniFilterMonthYear() {
        let month = null;
        let year = null;

        const monthSelect = document.querySelector('select[name="search_by_month"], select[name*="month"]');
        if (monthSelect) {
            const val = monthSelect.value;
            if (val) {
                const m = val.match(/\d+/);
                if (m) month = parseInt(m[0], 10);
            }
        }
        if (!month) {
            const monthBtns = Array.from(document.querySelectorAll('button[data-id="search_by_month"], .program-list-filters button, .card-header button'));
            for (let btn of monthBtns) {
                const titleOrText = (btn.getAttribute('title') || btn.innerText || '').trim();
                const m = titleOrText.match(/^T(\d{1,2})$/i) || titleOrText.match(/\b(?:Tháng|T)\s*(\d{1,2})\b/i);
                if (m) {
                    month = parseInt(m[1], 10);
                    break;
                }
            }
        }

        const yearSelect = document.querySelector('select[name="search_by_year"], select[name*="year"]');
        if (yearSelect && yearSelect.value && /20\d{2}/.test(yearSelect.value)) {
            year = parseInt(yearSelect.value, 10);
        }
        if (!year) {
            const yearBtns = Array.from(document.querySelectorAll('.program-list-filters button, .card-header button'));
            for (let btn of yearBtns) {
                const t = (btn.getAttribute('title') || btn.innerText || '').trim();
                const ym = t.match(/\b(202\d)\b/);
                if (ym) {
                    year = parseInt(ym[1], 10);
                    break;
                }
            }
        }

        return { month, year };
    }

    function extractAndSyncTimes(manual = false) {
        const rows = Array.from(document.querySelectorAll('table tbody tr'));
        if (rows.length === 0) return;

        const { month: pageMonth, year: pageYear } = getNasaniFilterMonthYear();
        const itemsToSync = [];
        let activeTargetTime = '';
        let completedTargetTime = '';

        let colIndexCode = -1;
        let colIndexFinish = -1;
        const ths = Array.from(document.querySelectorAll('table thead th, table thead td'));
        ths.forEach((th, idx) => {
            const txt = (th.innerText || th.textContent || '').trim().toLowerCase();
            if (txt.includes('mã hđ') || txt.includes('ma hd') || txt === 'mã hợp đồng') {
                colIndexCode = idx;
            } else if (txt.includes('ngày giờ ht') || txt.includes('giờ ht') || txt.includes('hạn ht')) {
                colIndexFinish = idx;
            }
        });

        rows.forEach(tr => {
            const trText = tr.innerText || tr.textContent || '';
            const allTds = Array.from(tr.querySelectorAll('td'));
            if (allTds.length < 3) return;

            let rowCode = '';
            if (colIndexCode >= 0 && allTds[colIndexCode]) {
                const cellCodeText = (allTds[colIndexCode].innerText || allTds[colIndexCode].textContent || '').trim();
                const cm = cellCodeText.match(/\b(\d{5,10})\b/);
                if (cm) rowCode = cm[1];
            }
            if (!rowCode && allTds[2]) {
                const cell2Text = (allTds[2].innerText || allTds[2].textContent || '').trim();
                const cm2 = cell2Text.match(/^(\d{5,10})$/) || cell2Text.match(/\b(\d{6,10})\b/);
                if (cm2) rowCode = cm2[1];
            }
            if (!rowCode) {
                const codeMatch = trText.match(/\b(0\d{5,9}|17\d{5,7}|25\d{6}|[1-9]\d{5,8})\b/);
                if (codeMatch) rowCode = codeMatch[1];
            }
            if (!rowCode) return;

            const allButtons = Array.from(tr.querySelectorAll('button, a, .btn, span, [class*="btn"]'));
            const hasNotifyLeaderBtn = trText.includes('TB trưởng nhóm') || allButtons.some(b => {
                const t = (b.innerText || b.textContent || '').trim();
                return t.includes('TB trưởng nhóm') || t.includes('trưởng nhóm');
            });

            const hasCompletedBadge = trText.includes('Link hoàn thành') ||
                                      trText.includes('TB up host') ||
                                      trText.includes('Upload Source') ||
                                      trText.includes('Web chưa BG') ||
                                      trText.includes('Còn thiếu chức năng');

            const isCompleted = !hasNotifyLeaderBtn && (hasCompletedBadge || !trText.includes('Dự kiến hoàn thành'));

            if (isCompleted) {
                let completedDt = '';
                if (colIndexFinish >= 0 && allTds[colIndexFinish]) {
                    completedDt = parseDt(allTds[colIndexFinish].innerText || allTds[colIndexFinish].textContent || '');
                }
                if (!completedDt) {
                    for (let i = allTds.length - 1; i >= 8; i--) {
                        const parsed = parseDt(allTds[i].innerText || allTds[i].textContent || '');
                        if (parsed) {
                            completedDt = parsed;
                            break;
                        }
                    }
                }
                if (!completedDt) {
                    const now = new Date();
                    const pad = (n) => String(n).padStart(2, '0');
                    completedDt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
                }

                let rowMonth = pageMonth;
                let rowYear = pageYear;
                if (completedDt) {
                    const ym = completedDt.match(/^(\d{4})-(\d{2})-\d{2}/);
                    if (ym) { rowYear = parseInt(ym[1], 10); rowMonth = parseInt(ym[2], 10); }
                }

                itemsToSync.push({
                    contract_code: rowCode,
                    is_completed: true,
                    completed_datetime: completedDt,
                    month: rowMonth,
                    year: rowYear,
                    target_project_path: null
                });

                if (reportCode && rowCode === reportCode) {
                    completedTargetTime = completedDt;
                }
                return;
            }

            let dtStr = '';
            const targetTd = allTds.find(td => {
                const text = td.innerText || td.textContent || '';
                const title = td.getAttribute('title') || td.querySelector('[title]')?.getAttribute('title') || td.querySelector('[data-original-title]')?.getAttribute('data-original-title') || '';
                return text.includes('Dự kiến hoàn thành') || title.includes('Thời hạn hoàn thành');
            });

            if (targetTd) {
                dtStr = parseDt(targetTd.innerText || targetTd.textContent || '');
            }
            if (!dtStr) {
                const badgeEl = tr.querySelector('[title*="Thời hạn hoàn thành"], [data-original-title*="Thời hạn hoàn thành"], [data-toggle="tooltip"][title*="hoàn thành"]');
                if (badgeEl) {
                    dtStr = parseDt((badgeEl.getAttribute('title') || badgeEl.getAttribute('data-original-title') || badgeEl.innerText || ''));
                }
            }
            if (!dtStr) {
                const btn = allButtons.find(b => (b.innerText || b.textContent || '').includes('TB trưởng nhóm'));
                if (btn) {
                    dtStr = parseDt(btn.innerText || btn.textContent || '');
                }
            }
            if (!dtStr && colIndexFinish >= 0 && allTds[colIndexFinish]) {
                const cellText = allTds[colIndexFinish].innerText || allTds[colIndexFinish].textContent || '';
                if (cellText.includes('Dự kiến') || cellText.includes('hoàn thành')) {
                    dtStr = parseDt(cellText);
                }
            }

            let rowMonth = pageMonth;
            let rowYear = pageYear;
            if (dtStr) {
                const ym = dtStr.match(/^(\d{4})-(\d{2})-\d{2}/);
                if (ym) { rowYear = parseInt(ym[1], 10); rowMonth = parseInt(ym[2], 10); }
            }

            if (dtStr) {
                itemsToSync.push({
                    contract_code: rowCode,
                    report_datetime: dtStr,
                    is_completed: false,
                    month: rowMonth,
                    year: rowYear,
                    target_project_path: (reportCode && rowCode === reportCode && projectPath) ? projectPath : null
                });

                if (reportCode && rowCode === reportCode) {
                    activeTargetTime = dtStr;
                }
            }
        });

        if (reportCode && projectPath) {
            const hasActiveTarget = itemsToSync.some(it => it.contract_code === reportCode && !it.is_completed);
            if (!hasActiveTarget) {
                const compItem = itemsToSync.find(it => it.contract_code === reportCode && it.is_completed);
                if (compItem) {
                    compItem.target_project_path = projectPath;
                }
            }
        }

        const timeEl = document.getElementById('antisky-hud-target-time');
        if (timeEl) {
            if (activeTargetTime) {
                timeEl.innerHTML = `🕒 Giờ HT dự kiến: <b style="color:#3fd9de;">${activeTargetTime}</b>`;
            } else if (completedTargetTime) {
                timeEl.innerHTML = `✓ <b style="color:#10b981;">Đã hoàn thành báo cáo</b> ${completedTargetTime ? '(' + completedTargetTime + ')' : ''}`;
            }
        }

        if (itemsToSync.length > 0 && (!hasSynced || manual)) {
            hasSynced = true;
            sendSyncToAntiSky(itemsToSync);
            const btnSync = document.getElementById('antisky-btn-sync-time');
            if (btnSync && manual) {
                btnSync.textContent = `✓ Đã quét ${itemsToSync.length} HĐ`;
                btnSync.style.borderColor = '#10b981';
                btnSync.style.color = '#10b981';
            }
        }
    }

    function triggerInput(el, val) {
        if (!el || val === undefined || val === null) return;
        try {
            el.focus();
            el.value = val;
            el.defaultValue = val;
            el.setAttribute('value', val);

            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
            el.dispatchEvent(new Event('keyup', { bubbles: true }));

            if (window.jQuery) {
                try {
                    window.jQuery(el).val(val).trigger('input').trigger('change').trigger('keyup');
                } catch(e) {}
            }
        } catch (e) {
            console.warn('[AntiSky Bridge] triggerInput error:', e);
        }
    }

    function fillModalForm(modal) {
        if (!modal) return;

        const allInputs = Array.from(modal.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea'));
        if (allInputs.length === 0) return;

        let filledCount = 0;

        if (adminUrl) {
            let urlInput = modal.querySelector('input[name*="link" i], input[name*="url" i], input[id*="link" i], input[id*="url" i], input[placeholder*="link" i], input[placeholder*="quản trị" i], input[placeholder*="url" i]')
                || allInputs.find(i => {
                    const text = (i.closest('.form-group, .mb-3, tr, div')?.innerText || '') + ' ' + (i.getAttribute('placeholder') || '') + ' ' + (i.name || '');
                    return /quản\s*trị|link|url|đường\s*dẫn/i.test(text);
                });
            if (!urlInput && allInputs.length >= 1) urlInput = allInputs[0];
            if (urlInput) {
                triggerInput(urlInput, adminUrl);
                filledCount++;
            }
        }

        if (adminUser) {
            let userInput = modal.querySelector('input[name*="user" i], input[name*="taikhoan" i], input[id*="user" i], input[id*="taikhoan" i], input[placeholder*="đăng nhập" i], input[placeholder*="username" i], input[placeholder*="tài khoản" i]')
                || allInputs.find(i => {
                    const text = (i.closest('.form-group, .mb-3, tr, div')?.innerText || '') + ' ' + (i.getAttribute('placeholder') || '') + ' ' + (i.name || '');
                    return /tên\s*đăng\s*nhập|username|tài\s*khoản|user/i.test(text);
                });
            if (!userInput && allInputs.length >= 2) userInput = allInputs[1];
            if (userInput) {
                triggerInput(userInput, adminUser);
                filledCount++;
            }
        }

        if (adminPass) {
            let passInput = modal.querySelector('input[type="password"], input[name*="pass" i], input[name*="matkhau" i], input[id*="pass" i], input[id*="matkhau" i], input[placeholder*="mật khẩu" i], input[placeholder*="password" i], input[placeholder*="pass" i]')
                || allInputs.find(i => {
                    const text = (i.closest('.form-group, .mb-3, tr, div')?.innerText || '') + ' ' + (i.getAttribute('placeholder') || '') + ' ' + (i.name || '');
                    return /mật\s*khẩu|password|pass/i.test(text);
                });
            if (!passInput && allInputs.length >= 3) passInput = allInputs[2];
            if (passInput) {
                triggerInput(passInput, adminPass);
                filledCount++;
            }
        }

        if (filledCount > 0) {
            const btn = document.getElementById('antisky-btn-fill-now');
            if (btn) {
                btn.style.background = '#10b981';
                btn.style.color = '#fff';
                btn.textContent = `✓ Đã điền ${filledCount} trường!`;
            }
        }
    }

    let isHandled = false;

    function findAndTriggerRow(forceClick = false) {
        if (!reportCode) return false;
        if (isHandled && !forceClick) return true;

        const rows = Array.from(document.querySelectorAll('table tbody tr'));
        if (rows.length === 0) return false;

        let targetRow = null;
        const cleanCodeNoZero = reportCode.replace(/^0+/, '') || reportCode;
        const safeCode = cleanCodeNoZero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const exactCodeRe = new RegExp('(?<![0-9])0*' + safeCode + '(?![0-9])');

        const candidateRows = [];
        for (let tr of rows) {
            const cells = Array.from(tr.querySelectorAll('td'));
            let matched = false;
            for (let td of cells) {
                const cellText = (td.innerText || td.textContent || '').trim();
                if (exactCodeRe.test(cellText)) {
                    matched = true;
                    break;
                }
            }
            if (!matched) {
                const rowText = tr.innerText || tr.textContent || '';
                if (exactCodeRe.test(rowText)) matched = true;
            }
            if (matched) {
                candidateRows.push(tr);
            }
        }

        if (candidateRows.length === 0) return false;

        candidateRows.sort((a, b) => {
            const score = (row) => {
                let s = 0;
                const text = row.innerText || row.textContent || '';
                const btns = Array.from(row.querySelectorAll('button, a, .btn'));
                const hasReportBtn = btns.some(btn => {
                    const t = (btn.innerText || btn.textContent || '').trim();
                    return t.includes('TB trưởng nhóm') || t.includes('trưởng nhóm') || t.includes('Thông báo') || t.includes('Báo cáo');
                });
                if (hasReportBtn) s += 10;
                if (text.includes('Link hoàn thành') || text.includes('TB up host') || text.includes('Upload Source')) s -= 5;
                if (targetYear && targetMonth) {
                    const ymMatch = text.match(/(\d{4})-(\d{2})-\d{2}/) || text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
                    if (ymMatch) {
                        const rY = parseInt(ymMatch[1].length === 4 ? ymMatch[1] : ymMatch[3], 10);
                        const rM = parseInt(ymMatch[1].length === 4 ? ymMatch[2] : ymMatch[2], 10);
                        if (rY === targetYear && rM === targetMonth) s += 20;
                    }
                }
                return s;
            };
            return score(b) - score(a);
        });

        targetRow = candidateRows[0];
        if (!targetRow) return false;

        isHandled = true;
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetRow.style.outline = '3px solid #3fd9de';
        targetRow.style.backgroundColor = 'rgba(63, 217, 222, 0.22)';
        targetRow.style.boxShadow = '0 0 20px rgba(63, 217, 222, 0.4)';
        targetRow.style.transition = 'all 0.4s ease';

        const allButtons = Array.from(targetRow.querySelectorAll('button, a, .btn'));
        let reportBtn = allButtons.find(b => {
            const t = (b.innerText || b.textContent || '').trim();
            return t.includes('TB trưởng nhóm') || t.includes('trưởng nhóm') || t.includes('Thông báo') || t.includes('Báo cáo');
        });

        if (!reportBtn) {
            reportBtn = targetRow.querySelector('.btn-success, [data-target*="modal"], [onclick*="notification"], [onclick*="report"]');
        }

        if (reportBtn) {
            setTimeout(() => {
                reportBtn.click();
                let fillAttempts = 0;
                const fillInterval = setInterval(() => {
                    fillAttempts++;
                    const modal = document.getElementById('notification-modal') || document.querySelector('.modal.show, .modal.in, div[role="dialog"]');
                    if (modal) {
                        fillModalForm(modal);
                        if (fillAttempts >= 6) clearInterval(fillInterval);
                    } else if (fillAttempts >= 30) {
                        clearInterval(fillInterval);
                    }
                }, 250);
            }, 350);
            return true;
        }

        return true;
    }

    const observer = new MutationObserver(() => {
        const activeModal = document.querySelector('.modal.show, .modal.in, #notification-modal, div[role="dialog"]');
        if (activeModal) {
            fillModalForm(activeModal);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });

    let attempts = 0;
    const interval = setInterval(() => {
        attempts++;
        extractAndSyncTimes(false);
        if (reportCode) {
            const done = findAndTriggerRow();
            if (done || attempts >= 30) {
                clearInterval(interval);
            }
        } else if (attempts >= 10) {
            clearInterval(interval);
        }
    }, 400);

    // Tự động quét lại định kỳ mỗi 8 giây khi người dùng đang mở tab NASANI
    setInterval(() => {
        extractAndSyncTimes(false);
    }, 8000);
})();
