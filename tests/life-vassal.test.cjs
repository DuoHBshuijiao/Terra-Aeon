'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const g={console};g.self=g;vm.createContext(g);
for(const file of ['noise-core.js','noise.js','hydro.js','human-rules.js','libraries.js','toponymy.js','phono-toponymy.js','anthroponymy.js','historical-names.js','culture-ext.js','history/date.js','history/query.js','navigation-overland.js','navigation.js','life-story.js','life-paths.js','life.js','life-text.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../site/engine/core',file),'utf8'),g,{filename:file});
const copy=x=>JSON.parse(JSON.stringify(x));
function generate(h,cfg,request,wrapRoute=route=>route){
  const W=h.FW,H=h.FH,world={P:{W,H,elev:new Float32Array(W*H).fill(100)},Cl:{biome:new Uint8Array(W*H).fill(3)},Hy:{lake:new Uint8Array(W*H)},cfg:{...cfg,radius:h.Rkm},history:h,Cv:{works:[],railLinks:[]}};
  return g.Life.generate(h,cfg,request,wrapRoute(g.Navigation.historyRouter(world)));
}
function fixture(){
  const h={E:120,nR:3,W:180,H:90,FW:360,FH:180,Rkm:6371,cx:[0,30,31,100],cy:[0,90,90,80],Y:Array(36).fill(0),pasture:[0,0,0,0],
    civs:[{name:'旧家文化',libId:'old'},{name:'新统治文化',libId:'new'}],ancient:[],religions:[{name:'旧信仰',founded:0,traits:[]},{name:'新信仰',founded:100,traits:[]}],
    cities:[{idx:0,r:1,x:30,y:90,founded:0,ruined:null,names:[[0,'旧城'],[70,'新城']]},{idx:1,r:2,x:31,y:90,founded:20,ruined:null,names:[[20,'商镇']]},{idx:2,r:3,x:100,y:80,founded:0,ruined:null,names:[[0,'远城']]}],
    provinces:[{created:0,abolished:null,names:[[0,'旧省'],[70,'新省']]}],
    own:{off:[0,0,2,3,4],year:[0,40,0,0],owner:[0,1,0,0]},provLog:{off:[0,0,1,2,3],year:[0,0,0],val:[0,0,-1]},cultLog:{off:[0,0,2,3,4],year:[0,40,0,0],val:[0,1,0,0]},relLog:{off:[0,0,1,2,3],year:[0,0,0],val:[0,0,0]},
    polities:[{born:0,died:40,names:[[0,'甲国']],gov:[[0,'旧制']],rulingCulture:[[0,0]]},{born:40,died:null,names:[[40,'乙国']],gov:[[40,'新制']],rulingCulture:[[40,1]]}],
    roads:[{id:'road-0',sa:0,sb:1,year:30,lines:[[30,90,31,90]],ferries:[]}],events:[],military:{effects:[],campaigns:[]}};
  const species=copy(g.HumanRules.SPECIES.slice(0,2));species[0].life={maturity:18,oldAge:80,maximum:160,infantMortality:0,adultMortality:0,oldAgeMortality:0};
  const sample=(year,groups)=>({year,calculatedThroughYear:year,offsets:[0,0,groups.length,groups.length+1,groups.length+2],species:[...groups.map(x=>x[0]),0,0],culture:[...groups.map(x=>x[1]),0,0],religion:[...groups.map(x=>x[2]),0,0],population:[...groups.map(x=>x[3]),800,200]});
  h.human={species,snapshots:[sample(0,[[0,0,0,1000],[1,1,-1,100]]),sample(100,[[1,1,1,500]])]};
  const lib=(id,surname,given)=>({id,label:id,cat:'agrarian',mode:'custom',n:{states:['国']},traits:[],x:{family:'sinitic',people:{surnames:[surname],given:[given],twoChar:0}}});
  const cfg={yearDays:365.25,day:24,customLibraries:[lib('old','旧','名'),lib('new','新','字')]};
  const req={id:'person-one',worldKey:'world-fixture',seed:'fixed-seed',mode:'birth',year:20,birthYear:20,birthDay:1,place:{kind:'city',id:0},species:0,culture:0,religion:0,familyClass:'craft'};
  return{h,cfg,req};
}

function politicalFixture(p, q, path='official') {
  const {h,cfg,req}=fixture();
  h.E=56; h.own.owner[1]=0; h.own.owner[3]=1;
  h.polities[0].died=null; h.polities[0].caps=[[0,0,1]];
  h.polities[1].born=0; h.polities[1].names=[[0,'乙国']]; h.polities[1].caps=[[0,2,3]];
  h.cities[2].x=32; h.cities[2].y=90; h.cx[3]=32; h.cy[3]=90;
  h.events=[{kind:'vassal',year:55,time:55+10/12,month:11,p,q,r:3,text:p===0?'乙国臣服于甲国，成为附庸':'甲国臣服于乙国，成为附庸'}];
  return {h,cfg,req:{...req,year:0,birthYear:0,familyClass:'learned',path,sex:'女'}};
}

test('the suzerain official regards another state submitting as an accepted vassal, not national humiliation',()=>{
  const {h,cfg,req}=politicalFixture(0,1);
  const p=generate(h,cfg,{...req,seed:'vassal-0'});
  const e=p.events.find(x=>x.result?.world?.kind==='vassal');
  assert.ok(e,'the historical event must reach the official');
  assert.equal(e.result.title,'接纳附庸');
  assert.match(e.result.text,/乙国臣服于甲国/);
  assert.doesNotMatch(e.result.text,/国耻|出使宗主国/);
});

test('the subordinate official can regard their own state submitting as humiliation',()=>{
  const {h,cfg,req}=politicalFixture(1,0);
  const p=generate(h,cfg,{...req,seed:'vassal-0'});
  const e=p.events.find(x=>x.result?.world?.kind==='vassal');
  assert.ok(e,'the historical event must reach the official');
  assert.equal(e.result.title,'称臣纳贡');
  assert.match(e.result.text,/甲国臣服于乙国/);
  assert.match(e.result.text,/国耻/);
});

test('a subordinate envoy is sent to the actual suzerain capital',()=>{
  const {h,cfg,req}=politicalFixture(1,0,'envoy');
  let witness;
  for(let i=0;i<60&&!witness;i++){
    const p=generate(h,cfg,{...req,seed:'vassal-envoy-'+i});
    const submission=p.events.find(x=>x.result?.world?.kind==='vassal');
    const trip=p.events.find(x=>x.kind==='migration'&&x.result?.purpose?.includes('奉命出使宗主国'));
    if(submission&&trip)witness={p,submission,trip};
  }
  assert.ok(witness,'a real envoy should undertake the event-specific diplomatic journey');
  assert.match(witness.trip.result.purpose,/宗主国乙国/);
  assert.equal(witness.trip.place.id,2);
});

test('a suzerain envoy does not treat a new vassal as their own suzerain',()=>{
  const {h,cfg,req}=politicalFixture(0,1,'envoy');
  for(let i=0;i<8;i++){
    const p=generate(h,cfg,{...req,seed:'vassal-master-envoy-'+i});
    const e=p.events.find(x=>x.result?.world?.kind==='vassal');
    if(!e)continue;
    assert.equal(e.result.title,'接纳附庸');
    assert.doesNotMatch(e.result.text,/国耻/);
    assert.ok(!p.events.some(x=>x.result?.purpose?.includes('奉命出使宗主国')));
    return;
  }
  assert.fail('the suzerain envoy must actually witness the historical event');
});

test('汉语家庭自动取名不改生平，保留自定复姓，子女同辈且避讳父母与祖辈', () => {
    const { h, cfg, req } = fixture();
    const lib = { id: 'han-classical', cat: 'agrarian', mode: 'fantasy' };
    cfg.customLibraries = [lib];
    for (const c of h.civs) c.libId = lib.id;
    const current = { ...cfg, histV: 9 };
    const preview = (config) => g.Life.rollName(h, config, 0, 'sample', '女', 1, 20, h.human.species[0].id, 'learned');
    assert.equal(preview(current), preview(current));
    assert.notEqual(preview(current), preview({ ...cfg, histV: 8 }));
    const timeline = (p) => p.events.map((e) => [e.kind, e.date, e.place?.id]);
    let witnessed = false;
    for (let i = 0; i < 15; i++) {
        const request = { ...req, seed: 'kin-' + i, sex: '女' };
        const p = generate(h, current, request);
        const old = generate(h, { ...cfg, histV: 8 }, request);
        assert.deepEqual(timeline(p), timeline(old));
        assert.notEqual(p.name, old.name);
        assert.ok(p.relations[0].name.startsWith(p.nameParts.surname));
        g.Life.validateRecord(p, request.worldKey);
        const custom = generate(h, current, { ...request, name: '司马承安' });
        assert.equal(custom.name, '司马承安');
        const children = custom.relations.filter((r) => r.role === 'child');
        if (children.length < 2) continue;
        assert.ok(custom.relations[0].name.startsWith('司马'));
        const family = [custom.name, ...custom.relations.map((r) => r.name)];
        assert.equal(new Set(family).size, family.length);
        const taboo = new Set(['承', '安', ...custom.relations.filter((r) => r.role !== 'child').flatMap((r) => [...g.Life.customName(r.name).given])]);
        for (const child of children) {
            assert.equal(child.name.slice(0, 2), '司马');
            assert.equal(child.name[2], children[0].name[2]);
            if (!taboo.has('守')) assert.equal(child.name[2], '守');
            assert.ok(![...child.name.slice(2)].some((c) => taboo.has(c)));
        }
        witnessed = true;
        break;
    }
    assert.ok(witnessed);
});

test('汉语预览和出生按相同家系种子取姓取名，家族地名保留完整复姓和来源', () => {
    const { h, cfg, req } = fixture();
    const lib = { id: 'han-classical', cat: 'agrarian', mode: 'fantasy' };
    cfg.customLibraries = [lib];
    cfg.histV = 12;
    for (const c of h.civs) c.libId = lib.id;
    const home = '欧阳家堡';
    h.cities[0].names[0][1] = home;
    const sizes = new Set();
    let local = 0;
    for (let i = 0; i < 12; i++) {
        const seed = 'home-probe/' + i;
        const request = { ...req, seed, sex: '男', familyClass: 'craft' };
        const preview = g.Life.rollName(h, cfg, 0, seed, '男', 1, 20, h.human.species[0].id, 'craft', home);
        const p = generate(h, cfg, request);
        assert.equal(p.name, preview);
        sizes.add(p.nameParts.given.length);
        assert.equal(new Set([p.name, ...p.relations.map((r) => r.name)]).size, p.relations.length + 1);
        if (p.birth.surnameSource) {
            local++;
            assert.equal(p.birth.surnameSource, home);
            assert.equal(p.nameParts.surname, '欧阳');
            assert.ok(p.relations[0].name.startsWith('欧阳'));
        }
    }
    assert.ok(local > 0 && local < 12);
    assert.equal(sizes.size, 2);
});

test('迁入支系在出生记事中保留迁出时的原乡，亲属承姓，手填不附会身世', () => {
    const { h, cfg, req } = fixture();
    const lib = { id: 'han-classical', cat: 'agrarian', mode: 'fantasy' };
    Object.assign(cfg, { customLibraries: [lib], histV: 12, seed: 417 });
    for (const c of h.civs) c.libId = lib.id;
    h.cities[2].names = [[0, '祁台'], [12, '新号']];
    h.human.peoples = { hanSettlements: new Float64Array([10, 3, 1, 0, 500]) };
    for (let i = 0; i < 150; i++) {
        const seed = 'settled/' + i;
        const clan = g.HistoricalNames.hanClan(lib, 12, h, {
            world: cfg.seed, culture: 0, region: 1, time: 20, background: 'craft', seed: seed + '/family/0'
        });
        if (clan?.origin.kind !== '迁入') continue;
        const request = { ...req, seed, sex: '男', familyClass: 'craft' };
        const p = generate(h, cfg, request);
        const preview = g.Life.rollName(h, cfg, 0, seed, '男', 1, 20, h.human.species[0].id, 'craft', '旧城');
        assert.equal(p.name, preview);
        assert.equal(p.birth.surnameSource, undefined);
        assert.deepEqual(p.birth.hanClan, clan.origin);
        assert.match(p.events[0].result.text, /推定.*祁台.*第10年迁入/);
        assert.doesNotMatch(p.events[0].result.text, /新号/);
        const children = p.relations.filter((r) => r.role === 'child');
        assert.ok([p.relations[0], ...children].every((r) => r.name.startsWith(clan.origin.surname)));
        g.Life.validateRecord(p, req.worldKey);
        if (!children.length) continue;
        const control = generate({ ...h, human: { ...h.human, peoples: {} } }, cfg, request);
        const timeline = (person) => person.events.map((e) => [e.kind, e.date, e.place?.id]);
        assert.deepEqual(timeline(p), timeline(control));
        const manual = generate(h, cfg, { ...request, name: '司马承安' });
        assert.equal(manual.name, '司马承安');
        assert.equal(manual.birth.hanClan, undefined);
        return;
    }
    assert.fail('未取到可检查亲属传承的迁入家庭');
});

test('草原亲属沿用父名和氏族，保留手填姓名，生平与旧版本一致', () => {
    const { h, cfg, req } = fixture();
    const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'phono-steppe');
    for (const c of h.civs) c.libId = lib.id;
    const current = { ...cfg, histV: 10, customLibraries: [lib] };
    const timeline = (p) => p.events.map((e) => [e.kind, e.date, e.place?.id]);
    for (const sex of ['男', '女']) {
        let witnessed = false;
        for (let i = 0; i < 20; i++) {
            const request = { ...req, seed: 'steppe-' + i, sex };
            const p = generate(h, current, request);
            const old = generate(h, { ...current, histV: 9 }, request);
            assert.deepEqual(timeline(p), timeline(old));
            assert.equal(p.name.split('·').length, 3);
            const father = p.relations[0].name.split('·');
            assert.ok(p.name.split('·')[1].startsWith(father[0]));
            assert.equal(p.nameParts.surname, father[1]);
            g.Life.validateRecord(p, request.worldKey);
            const custom = generate(h, current, { ...request, name: '托甘·塔那利·苏伦' });
            assert.equal(custom.name, '托甘·塔那利·苏伦');
            const children = p.relations.filter((r) => r.role === 'child');
            if (!children.length) continue;
            const parent = sex === '男' ? p : p.relations.find((r) => r.role === 'partner');
            for (const child of children) {
                const parts = child.name.split('·');
                assert.equal(parts.length, 3);
                assert.ok(parts[1].startsWith(parent.name.split('·')[0]));
                assert.equal(parts[2], parent.name.split('·').at(-1));
            }
            witnessed = true;
            break;
        }
        assert.ok(witnessed);
    }
});

test('出生地用当时旧名，家名由亲属继承，改名和取姓不改人生事件', () => {
    const { h, cfg, req } = fixture();
    const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'phono-germanic');
    h.civs[0].libId = lib.id;
    h.cities[0].names = [[0, '布伦堡'], [70, '新城']];
    const current = { ...cfg, histV: 12, customLibraries: [lib] };
    const timeline = (life) => life.events.map((e) => [e.kind, e.date, e.place?.id]);
    for (let i = 0; i < 40; i++) {
        const request = { ...req, seed: 'origin-' + i, sex: '男' };
        const p = generate(h, current, request);
        const child = p.relations.find((r) => r.role === 'child');
        if (!p.birth.surnameSource || !child) continue;
        const old = generate(h, { ...current, histV: 11 }, request);
        assert.equal(old.birth.surnameSource, undefined);
        assert.deepEqual(timeline(p), timeline(old));
        assert.equal(p.birth.surnameSource, '布伦堡');
        assert.equal(p.nameParts.surname, '冯布伦');
        assert.ok(p.relations[0].name.endsWith('·冯布伦'));
        assert.ok(child.name.endsWith('·冯布伦'));
        assert.match(p.events.find((e) => e.kind === 'birth').result.text, /布伦堡/);
        g.Life.validateRecord(p, request.worldKey);
        const hand = generate(h, current, { ...request, name: '手工名' });
        assert.equal(hand.name, '手工名');
        assert.equal(hand.birth.surnameSource, undefined);
        return;
    }
    assert.fail('没有出现可检查传承的家庭');
});

test('十个新表音库的亲属和预览均用本族姓名，换表不改变人生事件', () => {
    for (const id of Object.keys(g.PhonoEngine.providers).filter((k) => k !== 'phono-steppe')) {
        const { h, cfg, req } = fixture();
        const lib = g.CULTURE_LIBRARIES.find((l) => l.id === id);
        for (const c of h.civs) c.libId = id;
        const current = { ...cfg, histV: 11, customLibraries: [lib] };
        const request = { ...req, sex: '男' };
        const p = generate(h, current, request);
        const old = generate(h, { ...current, histV: 10 }, request);
        const timeline = (life) => life.events.map((e) => [e.kind, e.date, e.place?.id]);
        assert.deepEqual(timeline(p), timeline(old), id);
        assert.notEqual(p.name, old.name, id);
        assert.equal(p.nameParts.source, id);
        g.Life.validateRecord(p, request.worldKey);
        const preview = g.Life.rollName(h, current, 0, 'test', '女');
        assert.equal(preview, g.Anthroponymy.draw(lib, { histV: 11, seed: 'test', sex: '女' }).full);
        const father = p.relations[0].name.split('·');
        if (g.Anthroponymy.usesFather(lib, 11)) {
            assert.ok(p.name.split('·')[1].includes(father[0]), id);
            for (const child of p.relations.filter((r) => r.role === 'child')) {
                assert.ok(child.name.split('·')[1].includes(p.nameParts.given), id);
            }
        }
        if (id === 'phono-roman') assert.deepEqual(p.name.split('·').slice(1), father.slice(1));
        if (id === 'east-hybrid') assert.ok(father[0].startsWith(p.nameParts.surname));
        if (id === 'phono-roman' || id === 'east-hybrid') {
            const name = id === 'phono-roman' ? '塞里努斯·梅伦斯·费利斯' : '白田勇斗';
            const hand = generate(h, current, { ...request, name });
            assert.equal(hand.name, name);
            if (id === 'phono-roman') assert.ok(hand.relations[0].name.endsWith('·梅伦斯·费利斯'));
            assert.equal(hand.nameParts.surname, id === 'phono-roman' ? '梅伦斯' : '白田');
        }
    }
});

test('表音迁入支系在预览、出生、父名和亲属中一致，手工名保留，迁徙不影响人生', () => {
    for (const id of Object.keys(g.PhonoEngine.providers)) {
        const { h, cfg, req } = fixture();
        const lib = g.CULTURE_LIBRARIES.find((l) => l.id === id);
        Object.assign(cfg, { customLibraries: [lib], histV: 12, seed: 417 });
        for (const c of h.civs) c.libId = id;
        h.cities[0].names = [[0, '无名']];
        const home = g.PhonoEngine.providers[id].cities[0];
        h.cities[2].names = [[0, home], [12, '新号']];
        h.human.peoples = { phonoSettlements: new Float64Array([10, 3, 1, 0, 500]) };
        let seen = false;
        for (let i = 0; i < 180; i++) {
            const seed = 'settled/' + i;
            const clan = g.HistoricalNames.clan(lib, 12, h, {
                world: cfg.seed, culture: 0, region: 1, time: 20, background: 'craft', seed: seed + '/family/0'
            });
            if (clan?.origin.kind !== '迁入') continue;
            const request = { ...req, seed, sex: '男', familyClass: 'craft' };
            const p = generate(h, cfg, request);
            assert.equal(p.name, g.Life.rollName(h, cfg, 0, seed, '男', 1, 20, h.human.species[0].id, 'craft', '无名'), id);
            assert.equal(p.birth.surnameSource, undefined);
            assert.equal(p.birth.hanClan, undefined);
            assert.deepEqual(p.birth.phonoClan, clan.origin);
            assert.equal(p.nameParts.surname, clan.origin.surname);
            const text = p.events[0].result.text;
            assert.ok(text.includes(home) && text.includes('第10年迁入') && !text.includes('新号'));
            const parent = p.relations[0].name;
            assert.ok(parent.includes(clan.origin.surname), id + parent);
            if (g.Anthroponymy.usesFather(lib, 12)) assert.ok(p.name.split('·')[1].includes(parent.split('·')[0]), id);
            if (id === 'phono-roman') assert.equal(p.name.split('·')[2], parent.split('·')[2]);
            if (id === 'east-hybrid') assert.ok(p.name.startsWith(clan.origin.surname) && !p.name.includes('·'));
            g.Life.validateRecord(p, req.worldKey);
            const control = generate({ ...h, human: { ...h.human, peoples: {} } }, cfg, request);
            const timeline = (person) => person.events.map((e) => [e.kind, e.date, e.place?.id]);
            assert.deepEqual(timeline(p), timeline(control));
            const manual = generate(h, cfg, { ...request, name: '手工名' });
            assert.equal(manual.name, '手工名');
            assert.equal(manual.birth.phonoClan, undefined);
            seen = true;
            break;
        }
        assert.ok(seen, id);
    }
});

test('P1 重选人生时固定同一出生条件下的家庭种子，不让姓名随候选序号漂移', () => {
    const { h, cfg, req } = fixture();
    const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'east-hybrid');
    for (const c of h.civs) c.libId = lib.id;
    Object.assign(cfg, { customLibraries: [lib], histV: 12, seed: 1158 });
    const original = g.Anthroponymy.draw, used = [];
    h.E = 21; // 出生后仅一年，触发短生平重选。
    const seed = 'sim-east-hybrid-1158-4';
    const preview = g.Life.rollName(h, cfg, 0, seed, '男', 1, 20, h.human.species[0].id, 'labor', '旧城');
    try {
        g.Anthroponymy.draw = (l, options) => {
            if (/^\/family\/\d+$/.test(options.seed.slice(seed.length)))
                used.push(options.seed);
            return original(l, options);
        };
        const p = generate(h, cfg, { ...req, seed, familyClass: 'labor', sex: '男' });
        assert.ok(used.length >= 2);
        assert.deepEqual([...new Set(used)], [seed + '/family/0']);
        assert.equal(p.name, preview);
    } finally {
        g.Anthroponymy.draw = original;
    }
});

test('人生档案按月回放，固定种子复现，旧三版仍可读取', () => {
    const { h, cfg, req } = fixture();
    const input = {
        ...req,
        familyClass: 'learned',
        background: 'house',
        wealth: 18,
        path: 'local',
        temperament: 'careful'
    };
    const before = JSON.stringify(h);
    const p = generate(h, cfg, input);
    assert.deepEqual(copy(generate(h, cfg, input)), copy(p));
    assert.equal(JSON.stringify(h), before);
    assert.equal(p.profile.background, 'house');
    assert.equal(p.profile.resources.wealth, 18);
    assert.equal(p.story.navigationCalls, 0);
    assert.equal(p.story.role, 'local');
    assert.equal(g.Life.summary(p, 19).skills, undefined);
    const birth = g.Life.summary(p, 20),
        end = g.Life.summary(p, 120, true);
    assert.deepEqual(birth.skills, p.profile.skills);
    assert.equal(birth.tier, p.profile.tier);
    assert.equal(birth.mood, 55);
    assert.deepEqual(end.skills, p.state.skills);
    assert.equal(end.power, p.state.power);
    assert.equal(end.tier, p.state.tier);
    assert.ok(end.skills.learning > birth.skills.learning);
    assert.equal(Object.keys(end.skills).length, 8);
    assert.equal(Object.keys(p.profile.axes).length, 8);
    assert.ok(p.events.some((e) => e.result.quirk));
    assert.ok(!g.LifeText.biography(p, { year: 20 }).includes('早年立志'));
    assert.ok(g.LifeText.biography(p, { full: true }).includes(p.profile.quirks[0].text));
    const legacy = copy(p);
    delete legacy.profile;
    for (const e of legacy.events) {
        delete e.result.social;
        delete e.result.skills;
    }
    g.Life.validateRecord(legacy, req.worldKey);
    assert.equal(g.Life.summary(legacy, 120).skills, undefined);
    const broken = copy(p);
    broken.events[0].result.social[0] = 9;
    assert.throws(() => g.Life.validateRecord(broken, req.worldKey), /成长记录/);
    assert.throws(() => generate(h, cfg, { ...req, background: 'rich' }), /出身/);
});

test('十二文化分别读取出身、教育、职业、婚俗和家业词条，所有权重与内部标识可用', () => {
    const ids = Object.keys(require('../src/society/historical-name-rules.json'));
    assert.equal(ids.length, 12);
    const families = require('../src/society/life-families.json');
    assert.equal(families.length, 12);
    const unique = (list) => assert.equal(new Set(list).size, list.length);
    unique(families.map((f) => f.id));
    for (const f of families) {
        assert.ok(g.Life.CLASSES[f.group] && g.Life.SKILLS[f.skill] && f.weight > 0);
        assert.ok(Object.values(f.resources).every((n) => n >= 0 && n <= 100));
    }
    const lessons = [];
    for (const [i, id] of ids.entries()) {
        const { h, cfg, req } = fixture();
        const lib = id === 'han-classical' ? { id, cat: 'agrarian', mode: 'fantasy' } : g.CULTURE_LIBRARIES.find((c) => c.id === id);
        for (const c of h.civs) c.libId = id;
        Object.assign(cfg, { histV: 12, customLibraries: [lib] });
        const stem = id.replace(/^phono-/, '').replace('han-classical', 'han');
        const book = require('../src/society/' + stem + '-life-profile.json');
        assert.equal(book.id, id);
        assert.ok(book.mobility > 0 && book.literacy > 0 && book.patron && book.legacy && book.service);
        for (const [table, allowed] of [
            [book.families, g.Life.BACKGROUNDS],
            [book.careers, g.LifePaths.BY]
        ]) {
            for (const [key, value] of Object.entries(table))
                assert.ok(allowed[key] && Number.isFinite(value) && value > 0);
        }
        for (const key of Object.keys(book.labels)) assert.ok(g.Life.BACKGROUNDS[key]);
        const f = families[i];
        const p = generate(h, cfg, {
            ...req,
            familyClass: f.group,
            background: f.id,
            path: 'local',
            seed: 'culture-' + id
        });
        g.Life.validateRecord(copy(p), req.worldKey);
        assert.equal(p.profile.culture, id);
        const rule = book.labelRules[f.id];
        const tags = new Set(['state', 'city']);
        if (p.birth.hanClan?.kind === '望族' || p.birth.phonoClan?.kind === '望族') tags.add('clan');
        const expected = rule && !rule.needs.split(' ').every((key) => tags.has(key)) ? rule.fallback : book.labels[f.id] || f.label;
        assert.equal(p.profile.label, expected);
        const study = p.events.find((e) => e.kind === 'education').result;
        const sentence = study.education === 'literate' ? book.reading : book.training;
        assert.ok(study.text.includes(sentence));
        lessons.push(sentence);
        const marriage = p.events.find((e) => e.kind === 'partnership');
        if (marriage) assert.ok(marriage.result.text.includes(book.marriage));
        assert.equal(p.story.navigationCalls, 0);
    }
    unique(lessons);
    const axes = ['ambition', 'risk', 'mercy', 'loyalty', 'openness', 'restraint', 'trust', 'sensitivity'];
    for (const k of ['traits', 'contexts', 'quirks', 'obsessions']) {
        const rows = require('../src/society/personality-' + k + '.json');
        unique(rows.map((x) => x.label));
        for (const r of rows) {
            assert.ok(r.label && (r.text || r.wish));
            if (k === 'obsessions')
                assert.ok(
                    g.LifePaths.BY[r.path] &&
                        r.target > 0 &&
                        r.fulfilled &&
                        (g.Life.SKILLS[r.metric] ||
                            ['fame', 'wealth', 'power', 'service', 'journeys'].includes(r.metric))
                );
            if (k === 'traits' || k === 'contexts')
                assert.ok(
                    axes.includes(r.axis) &&
                        Number.isFinite(r.offset) &&
                        ['kin', 'deal', 'study', 'travel', 'career', 'crisis'].includes(r.scene)
                );
        }
    }
    for (const list of Object.values(require('../src/society/life-episodes.json')))
        assert.ok(list.length && list.every(Boolean));
});

test('同一性情仍有矛盾、相反选择与旧事回响，地方生计不调用寻路', () => {
    const { h, cfg, req } = fixture();
    const decisions = new Set(),
        origins = new Set();
    let conflict = 0,
        echoes = 0,
        rise = 0,
        fall = 0,
        studied = 0;
    for (let i = 0; i < 90; i++) {
        const p = generate(h, cfg, {
            ...req,
            familyClass: '',
            seed: 'choices-' + i,
            path: 'local',
            temperament: 'bold'
        });
        g.Life.validateRecord(p, req.worldKey);
        const c = p.profile;
        origins.add(c.background);
        assert.ok(c.traits.length >= 2 && c.traits.length <= 5 && c.quirks.length >= 1 && c.quirks.length <= 4);
        assert.equal(p.story.navigationCalls, 0);
        if (c.contexts.some((a) => c.traits.some((b) => a.axis === b.axis && a.offset * b.offset < 0))) conflict++;
        for (const [key, v] of Object.entries(p.state.skills)) assert.ok(v >= 1 && v <= c.potential[key]);
        for (const { result: r } of p.events) {
            if (r.decision === 'kin') decisions.add(r.support);
            if (r.decision === 'study') studied++;
            if (r.wish || r.decision === 'relief') echoes++;
            if (r.strata) {
                assert.ok(r.strata[1] <= 6);
                if (r.strata[1] > r.strata[0]) rise++;
                else fall++;
            }
        }
    }
    assert.ok(!origins.has('boat') && origins.size >= 7);
    assert.equal(decisions.size, 2);
    assert.ok(conflict && echoes && rise && fall && studied);
});

test('随缘改业可追溯，时局中的救助与拒绝都可能发生', () => {
    const { h, cfg, req } = fixture();
    h.military.effects = [
        {
            kind: 'disaster',
            id: 'disaster-test',
            regions: [1],
            startYear: 40,
            endYear: 41,
            severity: 0.7,
            text: '旧城遭灾'
        }
    ];
    let changed = 0;
    const relief = new Set();
    for (let i = 0; i < 36; i++) {
        let calls = 0;
        const p = generate(h, cfg, { ...req, wealth: 40, seed: 'career-' + i }, (route) => (...args) => {
            calls++;
            return route(...args);
        });
        assert.equal(p.selection.navigationCalls, calls);
        assert.ok(p.story.navigationCalls <= calls);
        g.Life.validateRecord(p, req.worldKey);
        assert.ok(p.story.navigationCalls <= 64);
        const turn = p.events.find((e) => e.result.decision === 'career');
        if (turn) {
            assert.equal(g.Life.summary(p, turn.year - 1).role, p.story.path);
            assert.equal(g.Life.summary(p, turn.year + 11 / 12).role, turn.result.role);
            changed++;
        }
        for (const e of p.events) if (e.result.decision === 'crisis') relief.add(e.result.help);
    }
    assert.ok(changed > 0);
    assert.equal(relief.size, 2);
});

test('扩写词库的事件条件、结果、经历和十二套文化偏好均有对应项', () => {
    const ep = require('../src/society/life-episodes.json');
    const outcomes = require('../src/society/life-outcomes.json');
    const lessons = new Set('literacy accounts craft medicine navigation farming herding martial speech'.split(' '));
    const facts = new Set(
        'mentor community craft command administration office battle diplomacy travel danger military rally ports missions preach holy devotion written medical workshop poem'.split(' ')
    );
    const needs = new Set(
        'state city river port water highland hill dry cold harvest rain beforeRain spring summer autumn winter yearEnd literate grownChild sickFamily debt calm drought'.split(' ')
    );
    const aids = new Set(['rations', 'famine', 'community', 'kin', ...ep.service.map((row) => row.help)]);
    function check(row) {
        assert.ok(row.text && typeof row.text === 'string');
        for (const k of row.jobs || []) assert.ok(g.Life.BACKGROUNDS[k] || g.LifePaths.BY[k], k);
        for (const k of row.needs || []) assert.ok(needs.has(k), k);
        if (row.from) assert.ok(aids.has(row.from));
        if (row.fact) assert.ok(facts.has(row.fact) || ['debt', 'repaid', 'sickFamily', 'accounts'].includes(row.fact));
    }
    for (const rows of Object.values(ep)) {
        assert.ok(rows.some((row) => !row.jobs && !row.needs && !row.from));
        for (const row of rows) check(row);
    }
    for (const row of [...ep.kin, ...ep.deal]) {
        const o = outcomes[row.kind];
        assert.ok(o.title && o.ok && o.no && o.bad && o.stake >= o.loss && o.loss >= 0 && o.gain >= -o.stake);
    }
    for (const row of ep.training) assert.ok(lessons.has(row.kind));
    for (const goal of require('../src/society/personality-obsessions.json'))
        for (const key of goal.requires || []) assert.ok(facts.has(key), key);
    for (const id of Object.keys(require('../src/society/historical-name-rules.json'))) {
        const stem = id.replace(/^phono-/, '').replace('han-classical', 'han');
        const book = require('../src/society/' + stem + '-life-profile.json');
        check(book.lesson);
        assert.ok(lessons.has(book.lesson.kind) && aids.has(book.helpPreference));
        for (const [k, weight] of Object.entries(book.trainingWeights)) assert.ok(lessons.has(k) && weight > 0);
        for (const [k, rule] of Object.entries(book.labelRules)) {
            assert.ok(book.labels[k] && rule.fallback);
            for (const key of rule.needs.split(' '))
                assert.ok(needs.has(key) || ['clan', 'pedigree', 'saltLake', 'fjord', 'mountainLake'].includes(key));
        }
    }
});

test('水域限定称谓、成人训练、求助回报和小传按当时事实生成', () => {
    const { h, cfg, req } = fixture();
    const lib = g.CULTURE_LIBRARIES.find((c) => c.id === 'phono-maritime');
    for (const c of h.civs) c.libId = lib.id;
    Object.assign(cfg, { histV: 12, customLibraries: [lib] });
    const book = require('../src/society/maritime-life-profile.json');
    const input = { ...req, path: 'local', background: 'craft', familyClass: 'craft' };
    assert.equal(generate(h, cfg, input).profile.label, book.labelRules.craft.fallback);
    h.cities[0].type = 'port';
    assert.equal(generate(h, cfg, input).profile.label, book.labels.craft);
    const outcomes = require('../src/society/life-outcomes.json');
    const seen = new Set();
    for (let i = 0; i < 70; i++) {
        const p = generate(h, cfg, { ...input, seed: 'port/' + i });
        const past = new Map();
        for (const e of p.events) {
            const r = e.result;
            if (r.sourceId) assert.ok(past.has(r.sourceId));
            if (r.decision === 'relief') {
                seen.add('echo');
                assert.ok(past.get(r.sourceId).helpKind);
            }
            if (r.decision === 'study') {
                seen.add(r.training === 'literacy' ? 'reading' : 'practice');
                assert.equal(r.education, r.training === 'literacy' ? 'literate' : 'practical');
            }
            if (r.transaction) {
                const o = outcomes[r.transaction];
                const ending = !r.support ? o.no : r.success ? o.ok : o.bad;
                assert.ok(r.text.replace(/（[^（）]* → [^（）]*）$/, '').endsWith(ending + '。'), r.text);
                assert.equal(r.gain, !r.support ? 0 : r.success ? o.gain : -o.loss);
            }
            if (r.wish) assert.doesNotMatch(r.wish, /济世救人|洞察症候|精研药石|传唱名篇|著书立说|聚众成势/);
            if (r.title === '家业渐稳' || r.title === '生计艰难')
                assert.doesNotMatch(r.text || '', /农具|田里收成|连月干旱|冬寒来得早/);
            past.set(e.id, r);
        }
        const sketch = g.LifeText.sketch(p, p.events);
        const quiet = p.events.filter((e) => e.kind === 'birth' || e.result.decision === 'service');
        if (quiet.length > 1) assert.ok(g.LifeText.sketch(p, quiet).includes(quiet[1].result.text.split('。')[0]));
        const first = g.LifeText.sketch(p, g.Life.eventsAt(p, p.birth.year));
        assert.equal(g.LifeText.sketch(p, []), '');
        assert.ok(first.includes(p.name) && !first.includes(p.profile.quirks[0].text));
        assert.ok(sketch.includes(p.profile.quirks[0].text));
        const spouse = p.relations.find((r) => r.role === 'partner');
        if (spouse) assert.ok(sketch.includes(spouse.name) && !first.includes(spouse.name));
        assert.equal(g.LifeText.sketch(copy(p), copy(p.events)), sketch);
    }
    assert.deepEqual(seen, new Set(['reading', 'practice', 'echo']));
});

test('义军可以在招募后当场聚众成势，诊治与创作心愿有可回溯的先例', () => {
    const goals = require('../src/society/personality-obsessions.json');
    for (const [goal, path, proof] of [
        ['聚众成势', 'rebel', (r) => r.fact === 'recruit' && r.social[1] >= 52],
        ['济世救人', 'physician', (r) => r.saved > 0],
        ['传唱名篇', 'bard', (r) => r.poem]
    ]) {
        const { h, cfg, req } = fixture();
        h.polities[0].died = null;
        h.own.owner[1] = 0;
        if (path === 'rebel')
            h.events = [{ kind: 'revolt', year: 38, time: 38, month: 1, p: 0, r: 1, text: '旧城爆发义军（春）' }];
        let confirmed = false;
        // 按当前表长寻找抽到该心愿的单愿种子，允许词库继续增补。
        for (let i = 0; i < goals.length * 100 && !confirmed; i++) {
            const seed = 'proof/' + i;
            const rnd = g.Life.random(seed + '/profile/wishes');
            if (rnd() < 0.56 || rnd() >= 0.85 || goals[Math.floor(rnd() * goals.length)].label !== goal) continue;
            const local = generate(h, cfg, { ...req, seed, path: 'local' });
            assert.ok(!local.events.some((e) => e.result.wish === goal));
            const p = generate(h, cfg, { ...req, seed, path });
            const at = p.events.findIndex((e) => e.result.wish === goal);
            if (at < 0) continue;
            const from = p.events.slice(0, at).find((e) => e.id === p.events[at].result.sourceId);
            assert.ok(from && proof(from.result), goal);
            confirmed = true;
        }
        assert.ok(confirmed, goal);
    }
});

test('水文释放季节图后按常驻气候网格判断南半球寒季，不把常年少雨当成旱灾', () => {
    const { h, cfg, req } = fixture();
    const lib = g.CULTURE_LIBRARIES.find((c) => c.id === 'phono-cordillera');
    for (const c of h.civs) c.libId = lib.id;
    Object.assign(cfg, { histV: 12, customLibraries: [lib] });
    const env = {
        P: { W: h.FW, H: h.FH, elev: new Float32Array(h.FW * h.FH).fill(1400) },
        K: { cW: 1, cH: 2, T0: [14, 3, 15, 26].map((t) => [24, t]), Ps: [[0, 0], [0, 0], [0, 0], [0, 0]] },
        Cl: { Ts: null, Ps: null }
    };
    const nav = () => assert.fail('乡里不需要寻路');
    const input = { ...req, path: 'local', background: 'herd', familyClass: 'labor' };
    const book = require('../src/society/cordillera-life-profile.json');
    assert.equal(g.Life.generate(h, cfg, input, nav).profile.label, book.labelRules.herd.fallback);
    assert.equal(g.Life.generate(h, cfg, input, nav, env).profile.label, book.labels.herd);
    let winter = 0;
    for (let i = 0; i < 40; i++) {
        const p = g.Life.generate(h, cfg, { ...input, background: 'farm', seed: 'southern-' + i }, nav, env);
        for (const e of p.events) {
            const text = e.result.text || '';
            assert.doesNotMatch(text, /连月干旱|入秋连阴|雨季前/);
            if (/冬寒来得早|一整个寒季|冬闲无事/.test(text)) {
                winter++;
                assert.ok([6, 7, 8].includes(e.date.month));
            }
        }
    }
    assert.ok(winter > 0);
});
