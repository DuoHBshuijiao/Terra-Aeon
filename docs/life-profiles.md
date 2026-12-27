# 人生推演与词库扩展

在人物创建页选择“随缘”或指定方向，展开“出生与出身”可选家庭和财力。已生成的人物可打开“人物档案”，用时间轴回看能力与境遇。“立足乡里”以当地谋生为主。指定方向保留原有仕途、战乱等历史转折，随缘角色另有一次主动改业机会。

## 编辑范围

词库均在 `src/society/`。构建时由 `scripts/build-ts.cjs` 内联到 `life.js`，页面和推演线程使用同一份数据。不要直接修改生成文件。资料按架空文化提供创作示例，权重不代表真实人口统计。

| 文件 | 内容 |
| --- | --- |
| `life-families.json` | 12 种出身、家庭资源、谋生职业、幼年经历 |
| `*-life-profile.json` | 每个文化一份。家庭与职业偏好、教育机会、社会流动、地方称谓和事件 |
| `life-episodes.json` | 亲族、交易、家业丰歉、互助、回报与求学共 161 条，带适用条件 |
| `life-outcomes.json` | 9 类求助与交易的资金门槛、损益和结果 |
| `personality-traits.json` | 80 种心理特质，每人抽 2～5 项 |
| `personality-contexts.json` | 50 种特定场景的性格偏移，每人抽 1～3 项 |
| `personality-quirks.json` | 96 种生活习惯，每人抽 1～4 项，传记择取早年和晚年细节 |
| `personality-obsessions.json` | 36 个心愿，多数人没有，少数人可以有两个 |

### 给扩写者的说明

请输出合法 UTF-8 JSON，保留既有键和条目，优先在数组末尾追加。同一文件内的 label 应唯一。文字用简体中文，避免限定公历年份、具体国家、性别、真实人物和特定物种，短句末尾不加句号。此前推演过的人物保留自己的档案，扩写后重新生成的结果可能改变。现阶段没有冻结词库版本。

- 家庭的 `id` 用于关联其他表。保留 `poor farm herd boat craft shop rich army letters faith house noble`。原四类 `group` 为 `labor craft trade learned`，兼容姓名生成和既有请求。家庭权重为正数。家产 wealth、家学 study、人脉 network、门望 standing 范围为 0～100。初始家境输入覆盖家产，包括 0。
- 八项能力为体魄 body、武勇 valor、才智 wit、学识 learning、谋略 strategy、交际 social、经营 manage、魅力 charm。家庭 skill 用其中一个键。lesson 只写早年实作短句，job 写当地谋生的职业名。
- 文化文件的 id 必须与 `historical-name-rules.json` 一致。文件名前缀为 han、steppe、maritime、desert、island、roman、germanic、slavic、celtic、savanna、cordillera、east-hybrid。原版和自定义文化缺少专表时使用通用配置。
- `families` 与 `careers` 是相对倍率，未列出时取 1。职业键为 `local official general envoy wanderer knight mercenary rebel merchant explorer missionary pilgrim scholar physician artisan bard`。保留其他职业的机会。literacy 影响读书概率，mobility 影响主动改业概率。建议倍率 0.6～2.5。地形、城市类型、首都、战争和宗教等也会改变机会。未指定出身时，渔船家庭需要出生城市或本地区当时有水港、河城记录。
- `labels` 按家庭 id 改写出身称呼。patron 是引荐者称谓。reading、training、service、legacy、marriage 分别用于读书、实作、地方互助、分理家业和成婚。每项是单句字符串。增加新键或新事件种类需要同步修改规则代码。
- 心理特质和情境偏移都包含 label、scene、axis、offset、text。offset 是对该情境下该轴的有符号修正值，建议绝对值 15～45。不同条目可冲突。text 是可以独立阅读的行为描述。怪癖只需 label 与 text，不必编造病因或动机。
- 有效组合如下。kin 亲眷使用 trust、mercy、loyalty。deal 交易使用 trust、restraint。study 求学使用 openness、restraint。career 改业使用 ambition、openness、loyalty、restraint，初始择业还读取 risk 和 mercy。travel 出行使用 risk。crisis 危机使用 mercy、risk、restraint。基础 sensitivity 影响遇挫后的心境变化。随机选择既有常态概率，也有临场意外，结局仍受资源、能力和历史约束。
- 心愿的 path 是相关职业。metric 可用八项能力或 fame、wealth、power、journeys、service。target 为达到心愿的门槛，service 用 1。wish 接在“心里还惦记着”后，fulfilled 是达成时的独立句。避免把未写入历史的政权、战争、亲属或死亡作为既定事实。

## 人物小传

在人物面板展开“配角灵感”，点击“复制人物小传”。回看某个月时，只摘取当月及以前公开的细节。“完整人生”允许摘取整段人生。小传优先配对恩情和回报、挫折和后续选择、努力和心愿，只有成家事件出现后才写入配偶姓名。出生时看不到日后的职业、怪癖和心愿。复制失败时正文会被选中，可以按 Ctrl+C。已有传记不重抽。

## 扩写事件

每组都是对象数组。保留至少一条没有 jobs、needs、from 限制的通用项，避免资料不足时没有候选。例子可以直接放进对应数组。

```json
{
    "training": [{ "text": "替船家清点货物，渐渐学会了从吃水深浅估算载重", "kind": "navigation", "needs": ["water"] }],
    "kin": [{ "text": "表亲想学木工，托人来打听哪位师傅肯收徒", "kind": "referral" }],
    "localGood": [{ "text": "替老客补好几套旧器，邻人也纷纷带了活计上门", "jobs": ["craft"], "fact": "craft" }],
    "service": [{ "text": "帮几户邻人写了文书，没有收取酬劳", "needs": ["literate"], "help": "writing" }],
    "relief": [{ "text": "托写文书的邻居还记着当年的情分，送了几袋谷物", "from": "writing" }]
}
```

- `jobs` 满足任意一项。乡里生计用家庭 id，出门谋生用当前职业键。手艺人和游方工匠分别用 craft 和 artisan。曾经做过某行不会永久满足这项条件。
- `needs` 须全部满足。城镇 city、有政权 state、河城 river、港口 port、水边 water、丘陵 hill、高地 highland、干燥 dry。水边以当时所在城的河港类型为据。当地春夏秋冬 spring summer autumn winter、寒冬气候 cold、秋冬收获期 harvest、年末 yearEnd、当季雨量充足 rain、雨季将至 beforeRain。识字 literate、子女已能分担事务 grownChild、家人近期患病 sickFamily、欠账 debt、近一年无灾疫或洗劫记录 calm、近一年有旱灾记录 drought。
- 气候常值用于判断场景是否合理。寒季按半球反转，季温差小于 5 度时不使用四季专属句。常年干燥不会自动触发旱灾。缺失气候数据时只使用有证据的条件。家庭称谓的 `labelRules` 使用空格分隔的必要条件和 fallback。clan 需要望族来源。pedigree、saltLake、mountainLake、fjord 仅保留原词及条件，目前没有相应证据时一直使用回退称谓。用户指定的出身仍保留。
- `kin.kind` 可用 loan 借贷、gift 资助、guarantee 担保、referral 引荐。`deal.kind` 可用 venture 合资、purchase 收购、lease 合租、contract 供货合约、credit 赊货。请让开头与 `life-outcomes.json` 中 ok、bad、no 三种结果都能衔接。stake 为可接受的最低家资，gain 为成功净变化，loss 为失败损失的正值或零。拒绝不扣钱。
- `training.kind` 可用 literacy 读写、accounts 算账、craft 手艺、navigation 舟行、medicine 辨药、farming 农作、herding 牧养、martial 武艺、speech 辞令。读写课才授予识字状态。其余课程提升相关能力，辨药不等于曾经救治病人。每份文化表的 lesson 提供一条地方课程，trainingWeights 调整通用课程相对概率，helpPreference 提高一类互助的机会。
- `service.help` 记录具体帮助，`relief.from` 必须与之对应。可以沿用 service 里的现成键，另有 community 地方互助、kin 帮助亲戚、rations 分粮、famine 饥年分粮。没有 from 的回报只写泛称。帮忙和回报至少隔两个生理年。localGood、localBad 还可用 fact 标记 mentor 授徒、craft 手艺、sickFamily 家人患病、debt 欠账或 repaid 还清。
- 心愿的 `path` 只影响择业，`requires` 是达成所需的全部经历。一般性愿望如攒钱可省略 requires。专门事迹请沿用同类愿望的键，避免用数值代替经历。例如 medical 要有诊治人数，written 要有著述，poem 要有作品，diplomacy 要有成功使节任务，missions 要在至少两个外地地区传道，holy 要亲至本教圣地，rally 要在义军中实际招募并保持在役。用 `sourceId` 回指相关事件。要增加新的事实类型，需同时在推演和测试中登记。

## 运行与兼容

只为请求中的人物计算。按独立种子抽家庭、天赋、心理、怪癖、情境、心愿和决策。能力在教育、成年及职业实践中增长，受个人潜力约束。特质在具体决定中生效，怪癖只影响叙述。大事能改变后来的信任、冒险倾向与自制力。望族来源提高门望和人脉，迁入支系可能收到原乡求助。不会凭同姓自动认定亲缘。未新增全世界家庭、递归亲属模拟或额外寻路阶段。

阶层为 0～7。流离失所可直接跌至 0，其他变动每次一级，间隔至少三个生理年。最高统治者一档留给既有历史人物，普通传记至多到执政显贵。出生模式最多三次候选，按不同经历、历史参与、转折和旧事呼应选择。居民模式仍以目标年月在当地生存为条件。每个候选最多调用 64 次导航，数量统计按候选计算。

沿用人物记录 v3 及旧版读取入口。新增可选 profile 记录先天条件和词条，事件结果 social 记录当时的阶层、权势、心境，skills 只在发生能力变化的节点保存。旧人物不补造档案。世界版本、世界历史、亲属关系格式和事件种类未变。

在仓库根目录执行 `npm.cmd run build:all` 和 `node --test tests/life-vassal.test.cjs` 检查扩写。若改动运行时，仍需执行 AGENTS.md 所列缓存更新和完整验收。
