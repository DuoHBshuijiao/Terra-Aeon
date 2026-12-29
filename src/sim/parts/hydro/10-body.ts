        // ---------- 6. 平滑 + 蜿蜒（端点固定、两端收为零、不入水） ----------
        const bendScale = Math.max(0.85, Math.min(1.6, WHyd / 900));
        const wet = (x: number, y: number) => G.Noise.coastSurface(eD, WHyd, HHyd, x, y) <= 0 || G.Noise.surface(lakeSoft, WHyd, HHyd, x, y) >= 0.5;
        const outHyd: number[] = [], outCells: number[] = [], guide: number[] = [], offs = [0];
        const mountainReaches = new Set<number>();
        const mountainBends = cfgHyd.terrainV >= 2 && !imported && !PHyd.editedLakes && !PHyd.surveyedRelief &&
            !cfgHyd.earthReference && !cfgHyd.terrainInput && !cfgHyd.riverEdits;
        for (const L of reaches) {
            let pts: any = L, cells: any = L.cells, fx: any = null;
            if (fixedV.size) { // 曲线河的顶点：原样保留
                fx = new Uint8Array(L.length / 7);
                let any = 0;
                for (let k = 0; k < fx.length; k++)
                    any |= fx[k] = fixedV.has(L[k * 7] + ',' + L[k * 7 + 1]) ? 1 : 0;
                if (!any)
                    fx = null;
            }
            for (let it = 0; it < 2; it++) {
                const n = pts.length / 7, np: any[] = [], nf: any[] = [], nc: any[] = [];
                const put = (k: number, f: number) => {
                    for (let c = 0; c < 7; c++)
                        np.push(pts[k * 7 + c]);
                    nf.push(f);
                    nc.push(cells[k]);
                };
                put(0, fx ? fx[0] : 0);
                for (let k = 0; k < n - 1; k++) {
                    if (fx && fx[k] && fx[k + 1]) { // 两端都是笔迹点：不切角
                        if (k > 0 && !(fx[k - 1] && fx[k]))
                            put(k, 1);
                        if (k + 1 < n - 1)
                            put(k + 1, 1);
                        continue;
                    }
                  for (const t of [0.25, 0.75]) {
                    const start = np.length;
                    for (let c = 0; c < 7; c++) {
                      np.push(pts[k * 7 + c] * (1 - t) + pts[(k + 1) * 7 + c] * t);
                    }
                    // 只退回本段较近的原顶点，避免在河曲贴近岸线时全河扫描。
                    if (wet(np[start], np[start + 1])) {
                      const source = (t < 0.5 ? k : k + 1) * 7;
                      np[start] = pts[source];
                      np[start + 1] = pts[source + 1];
                    }
                    nf.push(0);
                    nc.push(cells[t < 0.5 ? k : k + 1]);
                  }
                }
                put(n - 1, fx ? fx[n - 1] : 0);
                pts = np;
                cells = nc;
                if (fx)
                    fx = Uint8Array.from(nf);
            }
            const n = pts.length / 7;
            // 离笔迹点越近蜿蜒越弱，接上曲线河时不起折
            let near: any = null;
            if (fx) {
                near = new Float64Array(n).fill(1e9);
                for (let k = 0, last = -1e9; k < n; k++) {
                    if (fx[k])
                        last = k;
                    near[k] = k - last;
                }
                for (let k = n - 1, last = 1e9; k >= 0; k--) {
                    if (fx[k])
                        last = k;
                    near[k] = Math.min(near[k], last - k);
                }
            }
          for (let k = 0; k < n; k++) guide.push(pts[k * 7], pts[k * 7 + 1]);
          const phase = bendPhase(cfgHyd.seed, pts[0], pts[1]);
          let distance = 0, prevX = pts[0], prevY = pts[1];
          for (let k = 1; k < n - 1; k++) {
            const j = k * 7, x = pts[j], y = pts[j + 1];
            distance += Math.hypot(x - prevX, y - prevY);
            const tx = pts[j + 7] - prevX, ty = pts[j + 8] - prevY;
            prevX = x;
            prevY = y;
            if (fx?.[k]) continue;
            const norm = Math.hypot(tx, ty);
            if (norm < 1e-6) continue;
            let cx = Math.floor(x) % WHyd;
            if (cx < 0) cx += WHyd;
            const cell = Math.max(0, Math.min(HHyd - 1, Math.floor(y))) * WHyd + cx;
            const downstream = down[cell];
            const drop = downstream >= 0 ? Math.abs(eD[cell] - eD[downstream]) : 0;
            const freedom = 0.16 + 0.77 / (1 + drop / lowGrade);
            const taper = Math.min(1, k / 7, (n - 1 - k) / 7, near ? near[k] / 7 : 1);
            let offset = riverBend(distance / bendScale, phase) * freedom * taper;
            const ux = -ty / norm, uy = tx / norm;
            const bed = bil(eD, x, y);
            let allowance = lowGrade;
            if (mountainBends && bed > 120) {
                // 峡谷在切开前的坡面上，按平原坡降逐点拒绝河曲会使整段退回直线。
                // 用两岸高差限制横移。河线和下游刻谷使用同一组顶点，不移动汇流节点。
                const left = bil(eD, x + 1.35 * ux, y + 1.35 * uy);
                const right = bil(eD, x - 1.35 * ux, y - 1.35 * uy);
                const relief = Math.max(left, right, bed) - Math.min(left, right, bed, eHyd[cell]);
                const u = Math.min(1, Math.max(0, (relief - 140) / 420)) * Math.min(1, (bed - 120) / 300);
                const canyon = u * u * (3 - 2 * u);
                if (canyon > 0) {
                    mountainReaches.add(offs.length - 1);
                    const s = distance / bendScale;
                    const swing = 0.175 * Math.sin(2.35 * s + phase + 0.68 * Math.sin(s * 1.34)) +
                        0.058 * Math.sin(5.17 * s - phase);
                    offset += canyon * (taper * swing - 0.81 * offset);
                    allowance += canyon * Math.min(220, relief * 0.23);
                    const rise = bil(eD, x + ux * offset, y + uy * offset) - bed;
                    if (rise > allowance) offset *= 0.95 * allowance / rise;
                }
            }
            const nx = x + ux * offset, ny = y + uy * offset;
            if (ny < 0 || ny >= HHyd || wet(nx, ny)) continue;
            if (bil(eD, nx, ny) > bed + allowance) continue;
            pts[j] = nx;
            pts[j + 1] = ny;
          }
            for (const v of pts) outHyd.push(v);
            for (const c of cells) outCells.push(c);
            offs.push(outHyd.length / 7);
        }
        constrainRiverBends(outHyd, guide, offs, 7, WHyd, mountainReaches);
        // 汇入湖泊出口的支流：出湖河段从湖岸起笔，平滑后经过出口格的位置已不在格心，支流末端贴到出湖河段上（不留缝）
        {
            const first = new Map<any, any>();
            meta.forEach((m, i) => { if (m.start >= 0 && lakeIn[m.start] && !first.has(m.start))
                first.set(m.start, i); });
            meta.forEach((m, i) => {
                if (m.kind !== 'conf' || !first.has(m.cell))
                    return;
                const t = first.get(m.cell), c0 = centerHyd(m.cell), e0 = offs[i + 1] - 1;
                let best = -1, bd = Infinity;
                for (let k = offs[t]; k < Math.min(offs[t + 1], offs[t] + 12); k++) {
                    let dx = outHyd[k * 7] - c0[0];
                    dx -= Math.round(dx / WHyd) * WHyd;
                    const d = Math.hypot(dx, outHyd[k * 7 + 1] - c0[1]);
                    if (d < bd) {
                        bd = d;
                        best = k;
                    }
                }
                if (best >= 0) {
                    let x = outHyd[best * 7];
                    x += Math.round((outHyd[e0 * 7] - x) / WHyd) * WHyd;
                    outHyd[e0 * 7] = x;
                    outHyd[e0 * 7 + 1] = outHyd[best * 7 + 1];
                }
            });
        }
        // ---------- 7. 河口三角洲（原版地貌符号：三角洲平原 + 水下三角洲沉积前缘，面状表达，不画分汊） ----------
        const deltas: any[] = [], plume = new Float32Array(NHyd), wetland = new Uint8Array(NHyd), deltaPlain = new Uint8Array(NHyd);
        deltaCand.sort((a, b) => b.q - a.q);
        for (const D of deltaCand) {
            if (eHyd[D.cell] > 80)
                continue; // 只在低平海岸成三角洲
            if (deltas.some(o => Math.hypot(o.x - D.x, o.y - D.y) < 7))
                continue;
            const l = Math.hypot(D.dx, D.dy) || 1, ux = D.dx / l, uy = D.dy / l;
            const size = Math.min(5, 1.6 + 0.9 * Math.log10(D.q / qthHyd));
            deltas.push({ x: D.x, y: D.y, ux, uy, size, q: D.q });
            const R = Math.ceil(size * 2.6), cy = Math.round(D.y - 0.5), cx = Math.round(D.x - 0.5);
            for (let oy = -R; oy <= R; oy++)
                for (let ox = -R; ox <= R; ox++) {
                    const yy = cy + oy;
                    if (yy < 0 || yy >= HHyd)
                        continue;
                    const j = yy * WHyd + ((cx + ox) % WHyd + WHyd) % WHyd;
                    const along = ox * ux + oy * uy, across = Math.abs(-ox * uy + oy * ux), dist = Math.hypot(ox, oy);
                    if (oceanHyd[j]) {
                        if (along > -0.3 && eHyd[j] > -300 && across < size * 0.5 + along * 0.9) {
                            const v = Math.max(0, 1 - dist / (size * 2.3));
                            if (v > plume[j])
                                plume[j] = v;
                        }
                    }
                    else if (!lakeHyd[j] && (eHyd[j] < 60 || (eHyd[j] < 160 && dist < size)) && along <= 0.6 && along > -size * 1.6 && across < size * 0.3 + (along + size * 1.6) * 0.55)
                        deltaPlain[j] = 1;
                }
        }
