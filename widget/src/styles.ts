/** Shadow-DOM stylesheet. Colours come from CSS variables set per bot. */
export const css = `
:host{all:initial}
*{box-sizing:border-box;font-family:inherit}
.root{--c:#0f766e;--ct:#fff;--bg:#fff;--fg:#111827;--mut:#6b7280;--bd:#e5e7eb;--bub:#f3f4f6;--r:16px;
font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:var(--fg);-webkit-font-smoothing:antialiased}
.root.dark{--bg:#111827;--fg:#f3f4f6;--mut:#9ca3af;--bd:#374151;--bub:#1f2937}
button{font:inherit;cursor:pointer;border:0;background:none;color:inherit}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--c);outline-offset:2px}
.launch{position:fixed;bottom:var(--lift,20px);z-index:2147483646;display:flex;align-items:center;gap:8px;height:56px;min-width:56px;padding:0 16px;border-radius:28px;background:var(--c);color:var(--ct);box-shadow:0 8px 24px rgba(0,0,0,.18);transition:transform .15s}
.launch:hover{transform:translateY(-2px)}
.launch.icon-only{width:56px;padding:0;justify-content:center}
.launch svg{width:26px;height:26px;flex:none}
.launch img{width:40px;height:40px;border-radius:50%;object-fit:cover}
.right .launch,.right .panel{right:20px}.left .launch,.left .panel{left:20px}
.badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#dc2626;color:#fff;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center}
.panel{position:fixed;bottom:calc(var(--lift,20px) + 68px);z-index:2147483647;width:380px;height:min(640px,calc(100vh - 110px));display:flex;flex-direction:column;background:var(--bg);border-radius:var(--r);box-shadow:0 16px 48px rgba(0,0,0,.22);overflow:hidden;border:1px solid var(--bd)}
.panel.pop{animation:pop .18s ease-out}
@keyframes pop{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}
.full .panel{position:static;width:100%;height:100%;border-radius:0;box-shadow:none;border:0;animation:none}
.full{position:fixed;inset:0;background:var(--bub)}
.full .panel.pop{animation:none}
@media (min-width:800px){.full .panel{max-width:760px;margin:0 auto;border-left:1px solid var(--bd);border-right:1px solid var(--bd)}}
@media (max-width:480px){.panel{inset:0!important;width:100%;height:100%;border-radius:0;bottom:0}.open .launch{display:none}}
.head{display:flex;align-items:center;gap:10px;padding:14px 12px 14px 16px;background:var(--c);color:var(--ct)}
.head .av{width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-weight:700;flex:none;overflow:hidden}
.head .av img{width:100%;height:100%;object-fit:cover}
.head .t{flex:1;min-width:0}
.head .n{font-weight:600;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.head .s{font-size:12px;opacity:.9;display:flex;align-items:center;gap:6px}
.dot{width:8px;height:8px;border-radius:50%;background:#4ade80}.dot.off{background:#fbbf24}
.ib{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:none}
.head .ib:hover{background:rgba(255,255,255,.15)}
.ib svg{width:20px;height:20px}
.menu{position:absolute;top:60px;right:12px;z-index:3;min-width:220px;background:var(--bg);color:var(--fg);border:1px solid var(--bd);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.18);padding:6px}
.menu button,.menu a{display:flex;width:100%;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;text-align:left;text-decoration:none;color:inherit;font-size:14px}
.menu button:hover,.menu a:hover{background:var(--bub)}
.menu svg{width:18px;height:18px;color:var(--mut)}
.body{flex:1;overflow-y:auto;padding:16px 14px;display:flex;flex-direction:column;gap:8px;overscroll-behavior:contain;position:relative}
.banner{font-size:13px;background:#fef3c7;color:#92400e;padding:8px 12px;border-radius:10px}
.root.dark .banner{background:#422006;color:#fde68a}
.m{max-width:85%;padding:9px 13px;border-radius:16px;word-wrap:break-word;overflow-wrap:anywhere}
.m p{margin:0 0 6px}.m p:last-child{margin:0}.m ul,.m ol{margin:4px 0;padding-left:20px}
.m a{color:inherit;text-decoration:underline}
.m code{font-family:ui-monospace,monospace;font-size:12.5px;background:rgba(0,0,0,.06);padding:1px 4px;border-radius:4px}
.m.bot,.m.agent,.m.system{align-self:flex-start;background:var(--bub);border-bottom-left-radius:4px}
.m.system{font-size:13px;color:var(--mut);background:transparent;border:1px dashed var(--bd)}
.m.visitor{align-self:flex-end;background:var(--c);color:var(--ct);border-bottom-right-radius:4px}
.who{font-size:11px;color:var(--mut);margin:4px 4px -4px;display:flex;align-items:center;gap:6px}
.who img{width:22px;height:22px;border-radius:50%;object-fit:cover}
.src{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.src a{font-size:12px;padding:2px 8px;border-radius:10px;background:var(--bg);border:1px solid var(--bd);text-decoration:none;max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.file{display:flex;align-items:center;gap:6px;text-decoration:underline;overflow-wrap:anywhere;min-width:0}
.file img{max-width:200px;max-height:200px;border-radius:10px;display:block}
.typing{display:flex;gap:4px;padding:12px 14px}
.typing i{width:7px;height:7px;border-radius:50%;background:var(--mut);animation:b 1.2s infinite}
.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
@keyframes b{0%,60%,100%{opacity:.3;transform:none}30%{opacity:1;transform:translateY(-3px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
.qr{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 8px}
.qr button{padding:7px 12px;border-radius:16px;border:1px solid var(--c);color:var(--c);font-size:13px;background:var(--bg)}
.root.dark .qr button{color:var(--fg)}
.qr button:hover{background:var(--c);color:var(--ct)}
.qr.in{padding:0;margin:-2px 0 4px}
.lnk{display:inline-block;margin-top:8px;padding:7px 12px;border-radius:10px;background:var(--c);color:var(--ct)!important;text-decoration:none!important;font-weight:600;font-size:13px}
.mw{display:flex;flex-direction:column;gap:6px;align-self:stretch;max-width:100%}
.mw>.m{align-self:flex-start}
.cards{display:flex;gap:8px;overflow-x:auto;padding:2px 2px 6px;scroll-snap-type:x mandatory}
.card{flex:0 0 140px;scroll-snap-align:start;display:flex;flex-direction:column;gap:3px;padding:8px;border:1px solid var(--bd);border-radius:12px;background:var(--bg);font-size:12.5px}
.card img{width:100%;height:90px;object-fit:cover;border-radius:8px;background:var(--bub)}
.card b{font-weight:600;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.card span{opacity:.75}
.card button{margin-top:auto;padding:6px 8px;border-radius:8px;border:0;background:var(--c);color:var(--ct);font-size:12px;font-weight:600;cursor:pointer}
.acts{display:flex;gap:6px;padding:0 14px 8px;flex-wrap:wrap}
.acts a{display:flex;align-items:center;gap:6px;font-size:12.5px;padding:6px 10px;border-radius:16px;background:var(--bub);color:var(--fg);text-decoration:none}
.acts svg{width:15px;height:15px}
.comp{display:flex;align-items:flex-end;gap:4px;padding:10px;border-top:1px solid var(--bd)}
.comp textarea{flex:1;resize:none;border:0;outline:0;background:transparent;color:var(--fg);font:inherit;max-height:120px;padding:8px 6px;min-height:38px}
.comp textarea::placeholder{color:var(--mut)}
.comp .ib{color:var(--mut)}.comp .ib:hover{background:var(--bub);color:var(--fg)}
.comp .go{background:var(--c);color:var(--ct)}.comp .go:hover{background:var(--c);opacity:.9;color:var(--ct)}
.comp .go:disabled{opacity:.4;cursor:default}
.rec{color:#dc2626!important;animation:pulse 1s infinite}
.vrec{align-items:center}.vrec canvas{flex:1;min-width:0;height:32px}
.vdot{width:10px;height:10px;border-radius:50%;background:#dc2626;flex:none;animation:pulse 1s infinite}
.vrec.paused .vdot{animation:none;opacity:.4}
.vtime{font-variant-numeric:tabular-nums;font-size:14px;min-width:38px;color:var(--fg)}
.comp .vdel{color:#dc2626}
.vn{display:flex;align-items:center;gap:8px;min-width:190px;padding:2px 0}
.m.bot .vn,.m.agent .vn{margin-bottom:6px}
.vn button{width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;background:rgba(0,0,0,.08);color:inherit}
.m.visitor .vn button{background:rgba(255,255,255,.22)}
.vn button svg{width:16px;height:16px;fill:currentColor}
.vbar{flex:1;height:4px;border-radius:2px;background:rgba(127,127,127,.35);position:relative;overflow:hidden}
.vbar i{position:absolute;left:0;top:0;bottom:0;width:0;background:currentColor}
.vlen{font-size:12px;font-variant-numeric:tabular-nums;opacity:.85}
@keyframes pulse{50%{opacity:.5}}
.pend{display:flex;gap:6px;flex-wrap:wrap;padding:6px 12px 0}
.pend span{font-size:12px;padding:4px 6px 4px 8px;background:var(--bub);border-radius:8px;display:flex;gap:6px;align-items:center;max-width:100%;min-width:0}.pend b{font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}.pend img{width:48px;height:48px;object-fit:cover;border-radius:6px;display:block}.pend button{border:0;background:none;padding:2px;cursor:pointer;color:inherit;display:flex;flex-shrink:0}.pend button svg{width:14px;height:14px}
.foot{text-align:center;font-size:11px;color:var(--mut);padding:0 0 8px}
.foot a{color:inherit;text-decoration:none;font-weight:600}
.sheet{position:absolute;inset:0;z-index:4;background:rgba(0,0,0,.35);display:flex;align-items:flex-end}
.sc{background:var(--bg);color:var(--fg);flex:1 1 100%;width:100%;max-height:100%;overflow-y:auto;padding:18px;border-radius:16px 16px 0 0;display:flex;flex-direction:column;gap:10px;box-shadow:0 -8px 24px rgba(0,0,0,.18)}
.sc h3{margin:0;font-size:16px}.sc p{margin:0;color:var(--mut);font-size:13px}
.sc label{font-size:13px;font-weight:500;display:flex;flex-direction:column;gap:4px}
.sc input,.sc textarea,.rin textarea{font:inherit;width:100%;padding:9px 10px;border:1px solid var(--bd);border-radius:10px;background:var(--bg);color:var(--fg)}
.sc .err{color:#dc2626;font-size:12px;font-weight:400}
.row{display:flex;gap:8px;justify-content:flex-end}
.btn{padding:9px 16px;border-radius:10px;background:var(--c);color:var(--ct);font-weight:600}
.btn.sec{background:var(--bub);color:var(--fg)}
.stars{display:flex;gap:6px;justify-content:center}
.stars button{font-size:30px;line-height:1;color:#d1d5db}.stars button.on{color:#f59e0b}
.tz{position:fixed;bottom:calc(var(--lift,20px) + 68px);z-index:2147483646;max-width:min(300px,calc(100vw - 40px));display:flex;align-items:flex-start;gap:4px;padding:12px 8px 12px 14px;background:var(--bg);color:var(--fg);border:1px solid var(--bd);border-radius:var(--r);box-shadow:0 10px 30px rgba(0,0,0,.18);animation:pop .25s ease-out}
.right .tz{right:20px}.left .tz{left:20px}
.tz .tt{flex:1;text-align:left;font-size:14px;line-height:1.4;color:inherit}
.tz .x{flex:none;width:24px;height:24px;border-radius:12px;color:var(--mut);font-size:18px;line-height:1}
.rin{position:relative;margin:8px auto;max-width:300px;padding:12px;border:1px solid var(--bd);border-radius:12px;text-align:center;font-size:14px}
.rin .stars button{font-size:26px}.rin .stars button:hover,.rin .stars button:focus-visible{color:#f59e0b}
.rin .x{position:absolute;top:4px;right:6px;color:var(--mut);font-size:16px}
.rin textarea{width:100%;margin:8px 0;box-sizing:border-box}
.li{display:flex}.c{text-align:center}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
`;
