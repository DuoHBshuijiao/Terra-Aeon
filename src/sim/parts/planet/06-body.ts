        // ---------- 3. 板块边界与构造作用 ----------
        progressPl('板块边界', 0.14);
        const bOther = new Int32Array(cNPl).fill(-1), bConv = new Float32Array(cNPl), bShear = new Float32Array(cNPl);
        const cellXYZ = (i: number): [number, number, number] => { const y = (i / cW) | 0, x = i % cW; return [CPl.cosLat[y] * CPl.cosLon[x], CPl.cosLat[y] * CPl.sinLon[x], CPl.sinLat[y]]; };
        const boundaryCells: number[] = [];
        for (let y = 0; y < cH; y++)
            for (let x = 0; x < cW; x++) {
                const i = y * cW + x, p = plate[i];
                const nb = [y * cW + (x + 1) % cW, y * cW + (x - 1 + cW) % cW];
                if (y > 0)
                    nb.push(i - cW);
                if (y < cH - 1)
                    nb.push(i + cW);
                let bestC = 0, found = false;
                for (const j of nb) {
                    const q = plate[j];
                    if (q === p)
                        continue;
                    const a = cellXYZ(i), b = cellXYZ(j);
                    let nx = b[0] - a[0], ny = b[1] - a[1], nz = b[2] - a[2];
                    const dd = nx * a[0] + ny * a[1] + nz * a[2];
                    nx -= dd * a[0];
                    ny -= dd * a[1];
                    nz -= dd * a[2];
                    const nl = Math.hypot(nx, ny, nz) || 1;
                    nx /= nl;
                    ny /= nl;
                    nz /= nl;
                    const va = vel(p, ...a), vb = vel(q, ...a);
                    const rx = va[0] - vb[0], ry = va[1] - vb[1], rz = va[2] - vb[2];
                    const conv = rx * nx + ry * ny + rz * nz;
                    const sh = Math.hypot(rx - conv * nx, ry - conv * ny, rz - conv * nz);
                    if (!found || Math.abs(conv) > Math.abs(bestC)) {
                        bestC = conv;
                        bOther[i] = j;
                        bConv[i] = conv;
                        bShear[i] = sh;
                        found = true;
                    }
                }
                if (found)
                    boundaryCells.push(i);
            }
        // 球面坐标缓存（供最近边界 Voronoi、平滑边界走向与古缝合带复用）
        const PX = new Float32Array(cNPl), PY = new Float32Array(cNPl), PZ = new Float32Array(cNPl);
        for (let y = 0; y < cH; y++)
            for (let x = 0; x < cW; x++) {
                const i = y * cW + x;
                PX[i] = CPl.cosLat[y] * CPl.cosLon[x];
                PY[i] = CPl.cosLat[y] * CPl.sinLon[x];
                PZ[i] = CPl.sinLat[y];
            }
        // 同板块内多源 BFS：最近的边界格
        const src = new Int32Array(cNPl).fill(-1);
        // 最近边界点：按真实球面角距离做 8 邻域扫描传播（近似精确的 Voronoi），
        // 距离场连续，不会出现四方向洪泛造成的横竖直线台阶
        {
            const dist = new Float32Array(cNPl).fill(Infinity);
            for (const i of boundaryCells) {
                src[i] = i;
                dist[i] = 0;
            }
            const relax = (i: number, j: number) => {
                const s0 = src[j];
                if (s0 < 0 || plate[j] !== plate[i])
                    return;
                const d = 1 - (PX[i] * PX[s0] + PY[i] * PY[s0] + PZ[i] * PZ[s0]);
                if (d < dist[i]) {
                    dist[i] = d;
                    src[i] = s0;
                }
            };
            for (let pass = 0; pass < 4; pass++) { // 正反两向光栅扫描，按真实球面距离传递最近边界点（无堆、固定开销）
                if (pass % 2 === 0) {
                    for (let y = 0; y < cH; y++)
                        for (let x = 0; x < cW; x++) {
                            const i = y * cW + x;
                            relax(i, y * cW + (x - 1 + cW) % cW);
                            if (y > 0) {
                                relax(i, i - cW);
                                relax(i, (y - 1) * cW + (x - 1 + cW) % cW);
                                relax(i, (y - 1) * cW + (x + 1) % cW);
                            }
                        }
                }
                else {
                    for (let y = cH - 1; y >= 0; y--)
                        for (let x = cW - 1; x >= 0; x--) {
                            const i = y * cW + x;
                            relax(i, y * cW + (x + 1) % cW);
                            if (y < cH - 1) {
                                relax(i, i + cW);
                                relax(i, (y + 1) * cW + (x + 1) % cW);
                                relax(i, (y + 1) * cW + (x - 1 + cW) % cW);
                            }
                        }
                }
            }
        }
        // 辅助：用 5×5 邻域标签差估计平滑 3D 边界法向并投影为 2D 网格走向 double-angle (cos2θ, sin2θ)
        const smoothBoundaryStrike = (labels: Uint8Array, i: number): [number, number] => {
            const y0 = (i / cW) | 0, x0 = i - y0 * cW, lab = labels[i];
            const ax = PX[i], ay = PY[i], az = PZ[i];
            let nx = 0, ny = 0, nz = 0;
            for (let dy = -2; dy <= 2; dy++) {
                const yy = y0 + dy;
                if (yy < 0 || yy >= cH)
                    continue;
                for (let dx = -2; dx <= 2; dx++) {
                    if (!dx && !dy)
                        continue;
                    const xx = (x0 + dx + cW) % cW;
                    const j = yy * cW + xx;
                    const w = 1 / (dx * dx + dy * dy);
                    const sgn = labels[j] === lab ? -w : w;
                    nx += (PX[j] - ax) * sgn;
                    ny += (PY[j] - ay) * sgn;
                    nz += (PZ[j] - az) * sgn;
                }
            }
            // 投影到局部切平面
            const dot = nx * ax + ny * ay + nz * az;
            nx -= dot * ax;
            ny -= dot * ay;
            nz -= dot * az;
            const nLen = Math.hypot(nx, ny, nz);
            if (nLen < 1e-6)
                return [0, 0];
            nx /= nLen;
            ny /= nLen;
            nz /= nLen;
            // 投影到本地东 (+x) 与南 (+y) 网格基向量
            const cl = CPl.cosLat[y0], sl = CPl.sinLat[y0], clo = CPl.cosLon[x0], slo = CPl.sinLon[x0];
            const gnx = -slo * nx + clo * ny;
            const gny = sl * clo * nx + sl * slo * ny - cl * nz;
            const gLen = Math.hypot(gnx, gny);
            if (gLen < 1e-6)
                return [0, 0];
            // 走向垂直于边界法向
            const tx = -gny / gLen, ty = gnx / gLen;
            return [tx * tx - ty * ty, 2 * tx * ty];
        };
        // 辅助：经度循环、两极钳制的粗网格可分离盒滤波
        const blurCoarse = (field: Float32Array, radius: number, passes: number): Float32Array => {
            let cur = Float32Array.from(field);
            const tmp = new Float32Array(cNPl);
            const inv = 1 / (2 * radius + 1);
            for (let p = 0; p < passes; p++) {
                for (let y = 0; y < cH; y++) {
                    const row = y * cW;
                    for (let x = 0; x < cW; x++) {
                        let s = 0;
                        for (let dx = -radius; dx <= radius; dx++)
                            s += cur[row + ((x + dx) % cW + cW) % cW];
                        tmp[row + x] = s * inv;
                    }
                }
                for (let y = 0; y < cH; y++) {
                    for (let x = 0; x < cW; x++) {
                        let s = 0;
                        for (let dy = -radius; dy <= radius; dy++) {
                            const yy = y + dy < 0 ? 0 : y + dy >= cH ? cH - 1 : y + dy;
                            s += tmp[yy * cW + x];
                        }
                        cur[y * cW + x] = s * inv;
                    }
                }
            }
            return cur;
        };
        // 古造山缝合带：同一大陆内部不同核心的拼接线（无活跃抬升，但保留硬岩核与古残山地形根部）
        const sutureSrc = new Int32Array(cNPl).fill(-1);
        const sutureDist = new Float32Array(cNPl).fill(Infinity);
        const cStrikeC2Raw = new Float32Array(cNPl);
        const cStrikeS2Raw = new Float32Array(cNPl);
        if (!importedElev) {
            const sutureCells: number[] = [];
            for (let y = 0; y < cH; y++)
                for (let x = 0; x < cW; x++) {
                    const i = y * cW + x;
                    if (crust[i] <= 0.52)
                        continue;
                    const k0 = coreOf[i];
                    const r = y * cW + (x + 1) % cW, d = y < cH - 1 ? i + cW : -1;
                    if ((crust[r] > 0.52 && coreOf[r] !== k0) || (d >= 0 && crust[d] > 0.52 && coreOf[d] !== k0)) {
                        sutureSrc[i] = i;
                        sutureDist[i] = 0;
                        sutureCells.push(i);
                    }
                }
            const relaxSuture = (i: number, j: number) => {
                const s0 = sutureSrc[j];
                if (s0 < 0 || crust[i] <= 0.45)
                    return;
                const d = 1 - (PX[i] * PX[s0] + PY[i] * PY[s0] + PZ[i] * PZ[s0]);
                if (d < sutureDist[i]) {
                    sutureDist[i] = d;
                    sutureSrc[i] = s0;
                }
            };
            for (let pass = 0; pass < 4; pass++) {
                if (pass % 2 === 0) {
                    for (let y = 0; y < cH; y++)
                        for (let x = 0; x < cW; x++) {
                            const i = y * cW + x;
                            relaxSuture(i, y * cW + (x - 1 + cW) % cW);
                            if (y > 0) {
                                relaxSuture(i, i - cW);
                                relaxSuture(i, (y - 1) * cW + (x - 1 + cW) % cW);
                                relaxSuture(i, (y - 1) * cW + (x + 1) % cW);
                            }
                        }
                }
                else {
                    for (let y = cH - 1; y >= 0; y--)
                        for (let x = cW - 1; x >= 0; x--) {
                            const i = y * cW + x;
                            relaxSuture(i, y * cW + (x + 1) % cW);
                            if (y < cH - 1) {
                                relaxSuture(i, i + cW);
                                relaxSuture(i, (y + 1) * cW + (x + 1) % cW);
                                relaxSuture(i, (y + 1) * cW + (x - 1 + cW) % cW);
                            }
                        }
                }
            }
            for (const i of sutureCells) {
                const [sc2, ss2] = smoothBoundaryStrike(coreOf, i);
                cStrikeC2Raw[i] += sc2 * 0.45;
                cStrikeS2Raw[i] += ss2 * 0.45;
            }
        }
        // 活跃板块边界的连续平滑走向（非阶梯状）
        for (const i of boundaryCells) {
            const conv = bConv[i], sh = bShear[i];
            const w = conv > 0.05 ? 1.0 : conv < -0.05 ? 0.55 : sh > 0.06 ? 0.7 : 0.35;
            const [bc2, bs2] = smoothBoundaryStrike(plate, i);
            cStrikeC2Raw[i] += bc2 * w;
            cStrikeS2Raw[i] += bs2 * w;
        }
        const cStrikeC2 = blurCoarse(cStrikeC2Raw, 2, 2);
        const cStrikeS2 = blurCoarse(cStrikeS2Raw, 2, 2);
        const mScale = Math.pow(6400 / cfg.radius, 0.4) * [0.85, 1, 1.25][cfg.interior] * (0.75 + 0.25 * cfg.activity);
        const uplift = new Float32Array(cNPl);
        // M1 保留字段（粗网格）：活跃抬升率、构造类型、造山年代、4 类基岩与抗蚀度
        // tectonicType: 0 克拉通/洋盆, 1 陆陆碰撞, 2 俯冲/火山弧, 3 裂谷/离散, 4 转换/走滑
        // lithology: 0 酸性结晶岩, 1 基性玄武岩, 2 碳酸盐岩, 3 碎屑沉积岩
        const cUpliftRate = new Float32Array(cNPl);
        const cTectType = new Uint8Array(cNPl);
        const cOrogenAge = new Float32Array(cNPl);
        const cLithology = new Uint8Array(cNPl);
        const cErodibility = new Float32Array(cNPl);
        const nLith = simplex3Pl(cfg.seed + 131);
        const nLip = simplex3Pl(cfg.seed + 137);
        const nErod = simplex3Pl(cfg.seed + 149);
        const volcanoes: number[] = [];
        for (let i = 0; i < cNPl; i++) {
            const y = (i / cW) | 0;
            const a: [number, number, number] = [PX[i], PY[i], PZ[i]];
            const b = src[i];
            const cVal = crust[i];
            const absLat = Math.abs(CPl.lat[y]);
            let d = 99;
            let u = 0;
            let uRate = 0;
            let tType = 0;
            let age = 0.92;
            let shearZone = 0;
            let foreland = false;
            if (b >= 0) {
                const bb: [number, number, number] = [PX[b], PY[b], PZ[b]];
                d = ang(...a, ...bb);
                if (d <= 14) {
                    const conv = bConv[b], o = bOther[b];
                    const own = crust[b] > 0.5, oth = crust[o] > 0.5;
                    if (conv > 0.05) {
                        const S = Math.min(1.6, conv / 0.9);
                        if (own && oth) {
                            u = S * (4000 * bump(d, 0.6, 3.0) + 1500 * bump(d, 4, 6));
                            uRate = u;
                            if (d < 6.5) {
                                tType = 1;
                                age = Math.max(0.04, 0.28 - 0.14 * S + 0.02 * d);
                            }
                            else if (d < 10.5) {
                                foreland = true;
                            }
                        }
                        else if (own && !oth) {
                            u = S * (3900 * bump(d, 1.6, 2.2) - 600 * bump(d, 0, 0.6));
                            uRate = u;
                            if (d < 5.5) {
                                tType = 2;
                                age = Math.max(0.05, 0.26 - 0.12 * S + 0.02 * d);
                            }
                            else if (d < 9.5) {
                                foreland = true;
                            }
                        }
                        else if (!own && oth) {
                            u = -S * 3600 * bump(d, 0, 1.1);
                            uRate = u;
                            if (d < 3.0) {
                                tType = 2;
                                age = 0.15;
                            }
                        }
                        else {
                            u = plate[i] > plate[o] ? S * (3700 * bump(d, 1.5, 1.0) - 1200 * bump(d, 0, 0.5)) : -S * 3800 * bump(d, 0, 0.9);
                            uRate = u;
                            if (d < 3.5) {
                                tType = 2;
                                age = 0.15;
                            }
                        }
                        if (i === b && ((own && !oth) || (!own && !oth && plate[i] > plate[o])) && rndPl() < 0.08)
                            volcanoes.push(i);
                    }
                    else if (conv < -0.05) {
                        const S = Math.min(1.6, -conv / 0.9);
                        if (own) {
                            u = S * (-1000 * bump(d, 0, 1.2) + 450 * bump(d, 1.8, 1.0));
                            uRate = u;
                            if (d < 3.5) {
                                tType = 3;
                                age = Math.max(0.08, 0.28 - 0.1 * S);
                            }
                        }
                        else {
                            u = S * 1900 * bump(d, 0, 4.5);
                            uRate = u;
                            if (d < 4.5) {
                                tType = 3;
                                age = 0.15;
                            }
                        }
                    }
                    else {
                        const sh = bShear[b];
                        u = sh * 380 * bump(d, 0, 1.0) * (fbm3Pl(nF, a[0] * 6, a[1] * 6, a[2] * 6, 2) > 0 ? 1 : -0.6);
                        uRate = u;
                        if (d < 2.8 && sh > 0.06) {
                            tType = 4;
                            age = 0.25;
                            shearZone = Math.min(1, sh / 0.7) * bump(d, 0, 1.4);
                        }
                    }
                    if (d < 2.4 && bShear[b] > 0.12)
                        shearZone = Math.max(shearZone, Math.min(1, bShear[b] / 0.9) * bump(d, 0, 1.2));
                }
            }
            // 古老造山缝合带：保留初始古山脉地形与硬岩核，但活跃抬升率 U = 0
            let ancientCore = false;
            const s0 = sutureSrc[i];
            if (s0 >= 0 && tType === 0 && cVal > 0.52) {
                const dS = ang(...a, PX[s0], PY[s0], PZ[s0]);
                if (dS < 4.2) {
                    const bumpS = bump(dS, 0, 2.0);
                    u += 950 * bumpS;
                    age = Math.min(age, 0.72 + 0.04 * dS);
                    if (dS < 2.2)
                        ancientCore = true;
                }
            }
            uplift[i] = u * mScale;
            cUpliftRate[i] = uRate * mScale;
            cTectType[i] = tType;
            cOrogenAge[i] = age;
            // 4 类功能性基岩（按地质成因分布）：
            // 0 酸性结晶岩（克拉通地盾核 + 碰撞造山核 + 古缝合核）
            // 1 基性玄武岩（俯冲火山弧 + 裂谷轴部 + 洋壳 + 大火成岩省）
            // 2 碳酸盐岩（低中纬浅海陆棚/被动大陆边缘 + 碰撞外缘灰岩）
            // 3 碎屑沉积岩（前陆盆地 + 内陆盆地 + 广布地台盖层）
            const lithNoise = fbm3Pl(nLith, a[0] * 3.2, a[1] * 3.2, a[2] * 3.2, 3);
            const lipNoise = fbm3Pl(nLip, a[0] * 2.4 + 4.3, a[1] * 2.4, a[2] * 2.4, 3);
            let lith = 3;
            if (cVal <= 0.45) {
                lith = 1; // 洋壳以基性玄武岩为主
            }
            else if (tType === 2 && d < 3.6) {
                lith = 1; // 俯冲火山弧
            }
            else if (tType === 3 && d < 2.0) {
                lith = 1; // 陆内裂谷轴部玄武岩溢流
            }
            else if (tType === 1 && d < 3.2) {
                lith = lithNoise > -0.25 ? 0 : 2; // 碰撞核部花岗岩基，局部夹抬升灰岩
            }
            else if (ancientCore) {
                lith = 0; // 古造山缝合带硬岩核
            }
            else if (lipNoise > 0.46 && cVal > 0.56) {
                lith = 1; // 大火成岩省（玄武岩溢流台地）
            }
            else if (foreland) {
                lith = 3; // 前陆盆地碎屑沉积
            }
            else if (cVal > 0.74 && lithNoise > 0.05) {
                lith = 0; // 克拉通古老地盾结晶岩
            }
            else if (cVal > 0.45 && cVal < 0.68 && absLat < 48 && lithNoise < 0.22) {
                lith = 2; // 古浅海陆棚与被动大陆边缘碳酸盐岩
            }
            else if (lithNoise > 0.34) {
                lith = 0; // 内陆结晶岩隆起
            }
            else if (absLat < 40 && lithNoise < -0.22) {
                lith = 2; // 陆表海残余碳酸盐岩台地
            }
            cLithology[i] = lith;
            // 无量纲基岩抗蚀度 K（越大越易蚀）：基岩基线 × 局部非均质性 + 断层破碎带软化
            const baseK = lith === 0 ? 0.45 : lith === 1 ? 0.62 : lith === 2 ? 0.90 : 1.35;
            const het = 1 + 0.16 * fbm3Pl(nErod, a[0] * 7.5, a[1] * 7.5, a[2] * 7.5, 2);
            const kVal = baseK * het + 0.45 * shearZone;
            cErodibility[i] = kVal < 0.25 ? 0.25 : kVal > 1.85 ? 1.85 : kVal;
        }
        if (importedElev)
            // @ts-ignore 段内 return 在拼装后回到函数内，单独成段时是顶层 return
            return { ...plateData(), uplift };
