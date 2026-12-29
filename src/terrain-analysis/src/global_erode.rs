use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::f64::consts::PI;

const DX: [isize; 8] = [1, 1, 0, -1, -1, -1, 0, 1];
const DY: [isize; 8] = [0, 1, 1, 1, 0, -1, -1, -1];

// Flood always supplies sanitized heights. Sort the float bits first, then
// the cell index, preserving the original tie break even for signed zero.
#[inline]
fn flood_key(idx: usize, val: f32) -> u64 {
    let bits = if val == 0.0 { 0 } else { val.to_bits() };
    let ordered = if bits >> 31 != 0 { !bits } else { bits ^ 0x8000_0000 };
    ((ordered as u64) << 32) | idx as u64
}

#[inline]
fn sanitize(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

#[inline]
fn clamp_f64(v: f64, lo: f64, hi: f64) -> f64 {
    if !v.is_finite() {
        return lo;
    }
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
fn wrap_x(x: isize, w: usize) -> usize {
    // All callers use adjacent columns or a radius smaller than w.
    if x < 0 { (x + w as isize) as usize }
    else if x as usize >= w { x as usize - w }
    else { x as usize }
}

/// 经度环绕、两极钳制的可分离盒滤波（近似高斯挠曲低通滤波）。
fn box_blur(src: &[f32], tmp: &mut [f32], dst: &mut [f32], sums: &mut [f32], w: usize, h: usize, radius: usize, passes: usize) {
    dst.copy_from_slice(src);
    if radius == 0 || passes == 0 || w == 0 || h == 0 {
        return;
    }
    let rx = radius.min((w.saturating_sub(1)) / 2);
    let ry = radius.min(h.saturating_sub(1));
    let inv_x = 1.0 / (2 * rx + 1) as f32;
    let inv_y = 1.0 / (2 * ry + 1) as f32;

    for _ in 0..passes {
        for y in 0..h {
            let row = y * w;
            let mut sum = 0.0f32;
            for dx in -(rx as isize)..=(rx as isize) {
                sum += dst[row + wrap_x(dx, w)];
            }
            tmp[row] = sum * inv_x;
            for x in 1..w {
                let rem = wrap_x(x as isize - 1 - rx as isize, w);
                let add = wrap_x(x as isize + rx as isize, w);
                sum += dst[row + add] - dst[row + rem];
                tmp[row + x] = sum * inv_x;
            }
        }
        // Update the same sliding sum in each column, visiting contiguous
        // rows instead of striding across the full height for every column.
        sums.fill(0.0);
        for dy in -(ry as isize)..=(ry as isize) {
            let row = dy.max(0) as usize * w;
            for (sum, &value) in sums.iter_mut().zip(&tmp[row..row + w]) {
                *sum += value;
            }
        }
        for x in 0..w {
            dst[x] = sums[x] * inv_y;
        }
        for y in 1..h {
            let rem = (y - 1).saturating_sub(ry) * w;
            let add = (y + ry).min(h - 1) * w;
            let prev = &tmp[rem..rem + w];
            let next = &tmp[add..add + w];
            let out = &mut dst[y * w..(y + 1) * w];
            for x in 0..w {
                sums[x] += next[x] - prev[x];
                out[x] = sums[x] * inv_y;
            }
        }
    }
}

#[derive(Default)]
struct GlobalErode {
    w: usize,
    h: usize,
    // ABI slots 0..12 (append-only)
    elev: Vec<f32>,
    uplift: Vec<f32>,
    erodibility: Vec<f32>,
    runoff: Vec<f32>,
    veg_protect: Vec<f32>,
    paleo_glacial: Vec<f32>,
    evap: Vec<f32>,
    out_elev: Vec<f32>,
    out_sediment: Vec<f32>,
    out_erosion_rate: Vec<f32>,
    out_glacial_erosion: Vec<f32>,
    duration: f32,
    budget: [f64; 4],
    // Internal scratch buffers
    cos_lat: Vec<f64>,
    polar_damp: Vec<f64>,
    filled: Vec<f32>,
    visited: Vec<u8>,
    receiver: Vec<i32>,
    receiver_dist: Vec<f32>,
    stack: Vec<u32>,
    q: Vec<f64>,
    sed_flux: Vec<f64>,
    alpha: Vec<f64>,
    load_delta: Vec<f32>,
    blur_tmp: Vec<f32>,
    blur_out: Vec<f32>,
    tmp_elev: Vec<f32>,
    heap: BinaryHeap<Reverse<u64>>,
}

impl GlobalErode {
    fn prepare(&mut self, w: usize, h: usize) -> bool {
        let Some(cells) = w.checked_mul(h) else {
            return false;
        };
        if cells == 0 || cells > isize::MAX as usize / 8 {
            return false;
        }
        self.duration = 1.0;
        self.w = w;
        self.h = h;

        self.elev.resize(cells, 0.0);
        self.uplift.resize(cells, 0.0);
        self.erodibility.resize(cells, 1.0);
        self.runoff.resize(cells, 1.0);
        self.veg_protect.resize(cells, 0.5);
        self.paleo_glacial.resize(cells, 0.0);
        self.evap.resize(cells, 0.0);

        self.out_elev.resize(cells, 0.0);
        self.out_elev.fill(0.0);
        self.out_sediment.resize(cells, 0.0);
        self.out_sediment.fill(0.0);
        self.out_erosion_rate.resize(cells, 0.0);
        self.out_erosion_rate.fill(0.0);
        self.out_glacial_erosion.resize(cells, 0.0);
        self.out_glacial_erosion.fill(0.0);

        self.cos_lat.resize(h, 1.0);
        self.polar_damp.resize(h, 1.0);
        self.filled.resize(cells, 0.0);
        self.visited.resize(cells, 0);
        self.receiver.resize(cells, -1);
        self.receiver_dist.resize(cells, 1.0);
        self.stack.clear();
        if self.stack.capacity() < cells {
            self.stack.reserve(cells);
        }
        self.q.resize(cells, 0.0);
        self.sed_flux.resize(cells, 0.0);
        self.alpha.resize(cells, 0.0);
        self.load_delta.resize(cells, 0.0);
        self.blur_tmp.resize(cells, 0.0);
        self.blur_out.resize(cells, 0.0);
        self.tmp_elev.resize(cells, 0.0);
        self.heap.clear();
        let heap_cap = cells;
        if self.heap.capacity() < heap_cap {
            self.heap.reserve(heap_cap);
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn run(
        &mut self,
        w: usize,
        h: usize,
        steps: u32,
        cell_km: f32,
        k_base: f32,
        m_exp: f32,
        n_exp: f32,
        g_dep: f32,
        diff_base: f32,
        max_slope_tan: f32,
        glacial_k: f32,
        flexural_r: u32,
        final_glacial_pass: u32,
    ) {
        // 每次 run() 开头显式清零所有输出缓冲，防跨世界脏数据
        self.budget.fill(0.0);
        self.out_elev.fill(0.0);
        self.out_sediment.fill(0.0);
        self.out_erosion_rate.fill(0.0);
        self.out_glacial_erosion.fill(0.0);

        let cells = match w.checked_mul(h) {
            Some(c) if c > 0 && w == self.w && h == self.h && c <= self.elev.len() => c,
            _ => return,
        };

        for i in 0..cells {
            self.out_elev[i] = sanitize(self.elev[i]);
        }
        if steps == 0 {
            return;
        }

        // 预计算经纬网 cosLat 与极地保护衰减（|lat| > 82° 柔和衰减）
        for y in 0..h {
            let lat_deg = 90.0 - ((y as f64 + 0.5) / h as f64) * 180.0;
            let abs_lat = lat_deg.abs();
            let c = (lat_deg * PI / 180.0).cos().max(0.08);
            self.cos_lat[y] = c;
            self.polar_damp[y] = if abs_lat > 82.0 {
                let t = ((abs_lat - 82.0) / 8.0).clamp(0.0, 1.0);
                1.0 - 0.85 * t * t * (3.0 - 2.0 * t)
            } else {
                1.0
            };
        }

        let cell_km_f = clamp_f64(cell_km as f64, 1.0, 500.0);
        let k_base_f = clamp_f64(k_base as f64, 0.0, 20.0);
        let m_exp_f = clamp_f64(m_exp as f64, 0.1, 1.5);
        let _n_exp_f = clamp_f64(n_exp as f64, 0.5, 2.0);
        let g_dep_f = clamp_f64(g_dep as f64, 0.0, 5.0);
        let diff_base_f = clamp_f64(diff_base as f64, 0.0, 5.0);
        let max_slope_m_per_km = clamp_f64(max_slope_tan as f64, 0.02, 2.0) * 1000.0;
        let glacial_k_f = clamp_f64(glacial_k as f64, 0.0, 2.0);
        let flex_r = (flexural_r as usize).min(12);
        let dt = clamp_f64(self.duration as f64, 0.0, 1.0) / steps as f64;
        if dt == 0.0 { return; }
        // 径流和输沙以 900 km² 为一个参考格，输出预算转回 m·km²。
        let area_scale = (cell_km_f / 30.0).powi(2);
        let diagonals: Vec<f64> = self.cos_lat.iter()
            .map(|&cos| (cell_km_f * cos).hypot(cell_km_f))
            .collect();

        for step in 0..steps {
            self.load_delta.fill(0.0);
            self.visited.fill(0);
            self.receiver.fill(-1);
            self.receiver_dist.fill(cell_km_f as f32);
            self.heap.clear();
            self.stack.clear();

            // 1. 构造抬升（活跃造山带 U != 0，古老造山带与克拉通 U = 0）
            for i in 0..cells {
                let u = sanitize(self.uplift[i]) as f64;
                if u != 0.0 && (self.out_elev[i] > -250.0 || u > 0.0) {
                    let du = (u * dt * 0.22) as f32;
                    self.out_elev[i] += du;
                    self.load_delta[i] += du;
                }
            }

            // 2. 识别海平面汇点与干旱封闭内流洼地（防止强干旱雨影盆地被切穿出海）
            for y in 0..h {
                let row = y * w;
                for x in 0..w {
                    let i = row + x;
                    let z = self.out_elev[i];
                    if z <= 0.0 {
                        self.visited[i] = 1;
                        self.filled[i] = z;
                        // 深海不会接收陆地输沙，仅将沿岸海格入堆。
                        for d in 0..8 {
                            let ny = y as isize + DY[d];
                            if ny < 0 || ny >= h as isize { continue; }
                            if self.out_elev[ny as usize * w + wrap_x(x as isize + DX[d], w)] > 0.0 {
                                self.heap.push(Reverse(flood_key(i, z)));
                                break;
                            }
                        }
                    } else {
                        let ev = sanitize(self.evap[i]);
                        let ro = sanitize(self.runoff[i]);
                        if ev > 0.68 && ro < 0.28 && z > 15.0 {
                            let mut is_local_min = true;
                            for d in 0..8 {
                                let ny = y as isize + DY[d];
                                if ny < 0 || ny >= h as isize {
                                    continue;
                                }
                                let nx = wrap_x(x as isize + DX[d], w);
                                let nb = ny as usize * w + nx;
                                if self.out_elev[nb] < z {
                                    is_local_min = false;
                                    break;
                                }
                            }
                            if is_local_min {
                                self.visited[i] = 1;
                                self.filled[i] = z;
                                self.heap.push(Reverse(flood_key(i, z)));
                            }
                        }
                    }
                }
            }

            // 3. Priority-Flood 填洼与拓扑序构建（基准面 -> 山顶）
            if self.heap.is_empty() {
                let mut low = 0;
                for i in 1..cells {
                    if self.out_elev[i] < self.out_elev[low] { low = i; }
                }
                self.visited[low] = 1;
                self.filled[low] = self.out_elev[low];
                self.heap.push(Reverse(flood_key(low, self.filled[low])));
            }
            while let Some(Reverse(key)) = self.heap.pop() {
                let i = key as u32 as usize;
                self.stack.push(i as u32);
                let y = i / w;
                let x = i - y * w;
                let z_cur = self.filled[i];
                let dx_km = cell_km_f * self.cos_lat[y];
                let dy_km = cell_km_f;
                let diag_km = diagonals[y];

                for d in 0..8 {
                    let ny = y as isize + DY[d];
                    if ny < 0 || ny >= h as isize {
                        continue;
                    }
                    let nx = wrap_x(x as isize + DX[d], w);
                    let nb = ny as usize * w + nx;
                    if self.visited[nb] != 0 {
                        continue;
                    }
                    self.visited[nb] = 1;
                    self.receiver[nb] = i as i32;
                    let dist = if DX[d] == 0 {
                        dy_km
                    } else if DY[d] == 0 {
                        dx_km
                    } else {
                        diag_km
                    };
                    self.receiver_dist[nb] = dist as f32;
                    let z_nb = self.out_elev[nb];
                    let f_nb = if z_nb > z_cur + 1e-3 {
                        z_nb
                    } else {
                        z_cur + 1e-3
                    };
                    self.filled[nb] = f_nb;
                    self.heap.push(Reverse(flood_key(nb, f_nb)));
                }
            }

            // 4. 沿程蒸发耗水与径流累积（山顶 -> 基准面）
            for y in 0..h {
                let row = y * w;
                let area = self.cos_lat[y] * area_scale;
                for x in 0..w {
                    let i = row + x;
                    if self.out_elev[i] > 0.0 {
                        let ro = clamp_f64(self.runoff[i] as f64, 0.02, 4.0);
                        self.q[i] = ro * area;
                    } else {
                        self.q[i] = 0.0;
                    }
                }
            }

            for k in (0..self.stack.len()).rev() {
                let i = self.stack[k] as usize;
                let rec = self.receiver[i];
                if rec < 0 {
                    continue;
                }
                let rec_u = rec as usize;
                let y = i / w;
                let area = self.cos_lat[y] * area_scale;
                let ev = clamp_f64(self.evap[i] as f64, 0.0, 2.0);
                let q_eff = (self.q[i] - ev * 0.16 * area).max(0.0);
                self.q[i] = q_eff;
                if self.out_elev[rec_u] > 0.0 {
                    self.q[rec_u] += q_eff;
                }
                let erod = clamp_f64(self.erodibility[i] as f64, 0.25, 1.85);
                let veg = clamp_f64(self.veg_protect[i] as f64, 0.25, 1.0);
                let dist = (self.receiver_dist[i] as f64).max(1.0);
                let a = (k_base_f * erod * (1.18 - 0.58 * veg) * self.polar_damp[y]
                    * dt * q_eff.powf(m_exp_f) * 30.0 / dist).min(4.0);
                self.alpha[i] = a / (1.0 + a);
            }

            // 5. 当步隐式坡降 (n=1) 与净输沙交替迭代。填洼面只参与建图，随后复用为试算高程。
            // 末次按上游到下游提交，保证截断迭代和限幅后仍逐格守恒。
            self.filled.copy_from_slice(&self.out_elev);
            for sweep in 0..5 {
                let upstream_first = sweep % 2 == 0;
                let commit = sweep == 4;
                if upstream_first { self.sed_flux.fill(0.0); }
                for k in 0..self.stack.len() {
                    let pos = if upstream_first { self.stack.len() - 1 - k } else { k };
                    let i = self.stack[pos] as usize;
                    let z = self.out_elev[i] as f64;
                    let incoming = self.sed_flux[i];
                    if z <= 0.0 {
                        if commit { self.budget[2] += incoming * 900.0; }
                        continue;
                    }
                    let area = self.cos_lat[i / w] * area_scale;
                    let rec = self.receiver[i];
                    let dz = if rec < 0 {
                        if g_dep_f > 0.0 { (incoming / area).min(120.0 * dt) } else { 0.0 }
                    } else {
                        let a = self.alpha[i];
                        let drop = z - (self.filled[rec as usize] as f64).max(0.0);
                        // 沉降比例 G·A/(Q+G·A)，上限为全部来沙。反坡不能反向侵蚀。
                        let dep = if g_dep_f > 0.0 {
                            (incoming * g_dep_f / (self.q[i] + g_dep_f * area)).min(180.0 * dt)
                        } else { 0.0 };
                        (dep - a * (drop + dep).max(0.0))
                            .max(-650.0 * dt).max(-0.999 * z)
                    };
                    self.filled[i] = (z + dz) as f32;
                    if !upstream_first { continue; }
                    let outgoing = (incoming - dz * area).max(0.0);
                    if rec >= 0 { self.sed_flux[rec as usize] += outgoing; }
                    if commit {
                        self.out_elev[i] = self.filled[i];
                        self.load_delta[i] += dz as f32;
                        if rec < 0 { self.budget[3] += outgoing * 900.0; }
                        if dz > 0.0 {
                            self.budget[1] += dz * area * 900.0;
                            self.out_sediment[i] += dz as f32;
                        } else {
                            self.budget[0] -= dz * area * 900.0;
                            if step + 1 == steps { self.out_erosion_rate[i] = (-dz / dt) as f32; }
                        }
                    }
                }
            }

            // 6. 子步稳定坡面扩散（4 子步 + CFL 钳制）+ 临界休止角热力滑坡 + 冰川 U 谷侧向展宽
            let sub_steps = 4usize;
            let sub_dt = dt / sub_steps as f64;
            for sub in 0..sub_steps {
                self.tmp_elev.copy_from_slice(&self.out_elev);
                for y in 0..h {
                    let row = y * w;
                    let damp = self.polar_damp[y];
                    let dx_km = cell_km_f * self.cos_lat[y];
                    let dy_km = cell_km_f;
                    let wx_base = (30.0 / dx_km).powi(2);
                    let wy_base = (30.0 / dy_km).powi(2);
                    let w_norm = 2.0 * (wx_base + wy_base);
                    let y_up = if y > 0 { y - 1 } else { 0 };
                    let y_dn = if y + 1 < h { y + 1 } else { h - 1 };
                    for x in 0..w {
                        let i = row + x;
                        let z = self.tmp_elev[i] as f64;
                        if z <= 0.0 {
                            continue;
                        }
                        let xl = if x == 0 { w - 1 } else { x - 1 };
                        let xr = if x + 1 == w { 0 } else { x + 1 };
                        let zl = self.tmp_elev[row + xl] as f64;
                        let zr = self.tmp_elev[row + xr] as f64;
                        let zu = self.tmp_elev[y_up * w + x] as f64;
                        let zd = self.tmp_elev[y_dn * w + x] as f64;

                        let veg = clamp_f64(self.veg_protect[i] as f64, 0.25, 1.0);
                        let gl = clamp_f64(self.paleo_glacial[i] as f64, 0.0, 1.0);
                        let d_eff = diff_base_f * (0.35 + 0.65 * veg) * damp;
                        let lap = wx_base * (zl + zr - 2.0 * z) + wy_base * (zu + zd - 2.0 * z);
                        let diffusion = (d_eff * sub_dt * 0.35).min(0.18 / w_norm) * lap;
                        // 以局部排水方向近似冰流。横向只削切谷壁，避免用各向同性扩散填平谷底。
                        let rec = self.receiver[i];
                        let mut ice = 0.0;
                        if gl > 0.12 && rec >= 0 && glacial_k_f > 0.0 {
                            let j = rec as usize;
                            let cross_x = if j / w == y { 0.0 } else if j % w == x { 1.0 }
                                else { 1.0 / (1.0 + self.cos_lat[y].powi(2)) };
                            let wall = cross_x * (z - zl.min(zr)).max(0.0) * wx_base
                                + (1.0 - cross_x) * (z - zu.min(zd)).max(0.0) * wy_base;
                            // Discharge is fixed for all four slope passes. The
                            // transport coefficient is no longer needed until the next flood.
                            if sub == 0 {
                                self.alpha[i] = (self.q[i].ln_1p() / 4.0).min(1.0);
                            }
                            let channel = self.alpha[i];
                            ice = (glacial_k_f * gl * damp * sub_dt * (0.35 * wall + 60.0 * channel))
                                .min(240.0 * sub_dt).min(0.15 * z);
                        }
                        let mut dz = diffusion - ice;

                        // 临界休止角（热力滑坡钳制针刺陡坡）
                        let max_dx = max_slope_m_per_km * dx_km;
                        let max_dy = max_slope_m_per_km * dy_km;
                        let mut talus = 0.0;
                        if z - zl > max_dx {
                            talus -= (z - zl - max_dx) * 0.12;
                        }
                        if z - zr > max_dx {
                            talus -= (z - zr - max_dx) * 0.12;
                        }
                        if z - zu > max_dy {
                            talus -= (z - zu - max_dy) * 0.12;
                        }
                        if z - zd > max_dy {
                            talus -= (z - zd - max_dy) * 0.12;
                        }
                        dz += talus * (sub_dt * 40.0).min(1.0);

                        let z_next = (z + dz).max(z.min(0.2));
                        let d_actual = (z_next - z) as f32;
                        self.out_elev[i] = z_next as f32;
                        self.load_delta[i] += d_actual;
                        self.out_glacial_erosion[i] += ice.min((-d_actual as f64).max(0.0)) as f32;
                    }
                }
            }

            // 7. 岩石圈挠曲均衡近似（可分离低通滤波载荷变化 -> 山前压陷成前陆盆地、剥蚀区缓慢回弹）
            if flex_r > 0 {
                box_blur(
                    &self.load_delta,
                    &mut self.blur_tmp,
                    &mut self.blur_out,
                    &mut self.tmp_elev[..w],
                    w,
                    h,
                    flex_r,
                    2,
                );
                for i in 0..cells {
                    let z = self.out_elev[i];
                    if z > -300.0 {
                        // 净加重（抬升/沉积）引发区域性沉降，净剥蚀引发缓慢回弹
                        let flex_dz = (-0.42 * self.blur_out[i]).clamp(-180.0 * dt as f32, 180.0 * dt as f32);
                        let zn = z + flex_dz;
                        // 保护陆地与海洋边界不被挠曲轻易翻转
                        self.out_elev[i] = if z > 0.0 { zn.max(z.min(0.5)) } else { zn.min(z.max(-0.5)) };
                    }
                }
            }
        }

        // 8. 末轮冰川两段式深掘（Over-deepening，在主水文填洼循环之后执行，保留冰蚀湖与峡湾）
        if final_glacial_pass != 0 && glacial_k_f > 0.0 {
            self.tmp_elev.copy_from_slice(&self.out_elev);
            for y in 0..h {
                let row = y * w;
                let y_up = if y > 0 { y - 1 } else { 0 };
                let y_dn = if y + 1 < h { y + 1 } else { h - 1 };
                for x in 0..w {
                    let i = row + x;
                    let z = self.tmp_elev[i] as f64;
                    if z <= 0.0 {
                        continue;
                    }
                    let gl = clamp_f64(self.paleo_glacial[i] as f64, 0.0, 1.0);
                    if gl < 0.30 {
                        continue;
                    }
                    let xl = if x == 0 { w - 1 } else { x - 1 };
                    let xr = if x + 1 == w { 0 } else { x + 1 };
                    let avg_nb = 0.25
                        * (self.tmp_elev[row + xl] as f64
                            + self.tmp_elev[row + xr] as f64
                            + self.tmp_elev[y_up * w + x] as f64
                            + self.tmp_elev[y_dn * w + x] as f64);
                    // 仅在谷地凹槽（低于邻域均值）或高汇流冰川槽内深掘
                    let concavity = (avg_nb - z).max(0.0);
                    let q_fac = (self.q[i].ln_1p() / 4.0).clamp(0.0, 1.0);
                    let trough = (concavity / 120.0).clamp(0.0, 1.0).max(q_fac * 0.65);
                    if trough > 0.08 {
                        let cut = (glacial_k_f * 140.0 * (gl - 0.25) * trough).min(220.0);
                        self.out_elev[i] = (z - cut) as f32;
                        self.out_glacial_erosion[i] += cut as f32;
                    }
                }
            }
        }
    }
}

thread_local! {
    static GLOBAL_ERODE: RefCell<GlobalErode> = RefCell::new(GlobalErode::default());
}

#[no_mangle]
pub extern "C" fn global_erode_prepare(w: u32, h: u32) -> u32 {
    GLOBAL_ERODE.with(|cell| u32::from(cell.borrow_mut().prepare(w as usize, h as usize)))
}

#[no_mangle]
pub extern "C" fn global_erode_buffer(slot: u32) -> *mut u8 {
    GLOBAL_ERODE.with(|cell| {
        let mut st = cell.borrow_mut();
        match slot {
            0 => st.elev.as_mut_ptr() as *mut u8,
            1 => st.uplift.as_mut_ptr() as *mut u8,
            2 => st.erodibility.as_mut_ptr() as *mut u8,
            3 => st.runoff.as_mut_ptr() as *mut u8,
            4 => st.veg_protect.as_mut_ptr() as *mut u8,
            5 => st.paleo_glacial.as_mut_ptr() as *mut u8,
            6 => st.evap.as_mut_ptr() as *mut u8,
            7 => st.out_elev.as_mut_ptr() as *mut u8,
            8 => st.out_sediment.as_mut_ptr() as *mut u8,
            9 => st.out_erosion_rate.as_mut_ptr() as *mut u8,
            10 => st.out_glacial_erosion.as_mut_ptr() as *mut u8,
            11 => std::ptr::addr_of_mut!(st.duration).cast(),
            12 => st.budget.as_mut_ptr().cast(),
            _ => std::ptr::null_mut(),
        }
    })
}

#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn global_erode_run(
    w: u32,
    h: u32,
    steps: u32,
    cell_km: f32,
    k_base: f32,
    m_exp: f32,
    n_exp: f32,
    g_dep: f32,
    diff_base: f32,
    max_slope_tan: f32,
    glacial_k: f32,
    flexural_r: u32,
    final_glacial_pass: u32,
) {
    GLOBAL_ERODE.with(|cell| {
        cell.borrow_mut().run(
            w as usize,
            h as usize,
            steps,
            cell_km,
            k_base,
            m_exp,
            n_exp,
            g_dep,
            diff_base,
            max_slope_tan,
            glacial_k,
            flexural_r,
            final_glacial_pass,
        );
    });
}
