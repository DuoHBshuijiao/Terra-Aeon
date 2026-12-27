# 11 个表音文化的音系、地名与人名联动

每个文化有三份独立的 UTF-8 JSON。以草原为例，`steppe-phonology.json` 管原音、转写、地名词根和联动读音，`steppe-person-names.json` 管名字、氏族与父名，`steppe-regional-clans.json` 管[地域优势姓氏、望族和迁入支系](phonographic-clans.md)。另有一份共用的 `historical-name-rules.json`，按文化 ID 选择来源、触发概率、可用词缀及前后位置。这些文件都在 `src/society/`，由构建脚本内联。只扩某一文化时，可以把该文化三份文件和共用表中对应的一项一起交给资料整理者。

| 文化 | 音系及地名 | 人名 | 联动要点 |
| --- | --- | --- | --- |
| 海岭表音语 | [maritime-phonology.json](../src/society/maritime-phonology.json) | [maritime-person-names.json](../src/society/maritime-person-names.json) | 地名派生家族名，港只用于港口 |
| 草原黏着语 | [steppe-phonology.json](../src/society/steppe-phonology.json) | [steppe-person-names.json](../src/society/steppe-person-names.json) | 城市和河名都参与元音和谐，金与昆依末元音选择 |
| 沙海辅音根 | [desert-phonology.json](../src/society/desert-phonology.json) | [desert-person-names.json](../src/society/desert-person-names.json) | 三辅音名与父名分开，里与利按近音处理 |
| 南洋开音节 | [island-phonology.json](../src/society/island-phonology.json) | [island-person-names.json](../src/society/island-person-names.json) | 保留 echoRoots 中的叠名，避免建城时再接相同的瓦卡 |
| 帝国宽元音 | [roman-phonology.json](../src/society/roman-phonology.json) | [roman-person-names.json](../src/society/roman-person-names.json) | 检查个人名、氏族名、支系名的两处衔接 |
| 北港硬塞音 | [germanic-phonology.json](../src/society/germanic-phonology.json) | [germanic-person-names.json](../src/society/germanic-person-names.json) | 家名前置冯，反向冠名去掉家名前缀 |
| 林原长辅音 | [slavic-phonology.json](../src/society/slavic-phonology.json) | [slavic-person-names.json](../src/society/slavic-person-names.json) | 保留 grad 的 d 韵尾，检查后置父名与姓首 |
| 雾岭古音系 | [celtic-phonology.json](../src/society/celtic-phonology.json) | [celtic-person-names.json](../src/society/celtic-person-names.json) | 家名前置奥，城镇可前置邓 |
| 旷野元音系 | [savanna-phonology.json](../src/society/savanna-phonology.json) | [savanna-person-names.json](../src/society/savanna-person-names.json) | 注意单字后缀也可能导致整词 ABAB 重复 |
| 绝壁复音节 | [cordillera-phonology.json](../src/society/cordillera-phonology.json) | [cordillera-person-names.json](../src/society/cordillera-person-names.json) | 不引入 b、d、g，避免重复帕塔 |
| 东洲混用风 | [east-hybrid-phonology.json](../src/society/east-hybrid-phonology.json) | [east-hybrid-person-names.json](../src/society/east-hybrid-person-names.json) | 人名按指定的字和音拍衔接，姓在名前 |

## P3 姓氏多样性与自然度

以北港的梅尔贝克为例，冯梅尔贝克保留领地名，梅尔森、梅尔斯塔德来自同一个词根。出生地与家族成立地仍然按当时的历史记录选取。能否由地取姓由历史表的 `origin` 控制。在符合条件的家庭中，家系种子决定沿用当地常见姓，还是采用另一支系姓。给定种子和词库后结果固定，亲属继承已有家名。

每个 `*-phonology.json` 的 `links.family` 控制该文化的派生方式。

| 字段 | 扩充方法 |
| --- | --- |
| `homeShare` | 多个姓都可用时，优先取当地常见姓的百分比。当前样例分布在 55 至 68 之间。只有一种合法姓时直接采用。 |
| `preferredLength` | 译写后的偏好字数。过长的候选降权。能查到原始词根时可用短词根配支系词尾，不按固定字数截断。 |
| `branches` | 备用支系词尾。每个词尾须在同文件 `links.sounds` 标原音。草原要一并检查前后元音和谐变体。北港、雾岭的支系词尾接在词根后，不再额外冠领地前缀。 |
| `inheritedEndings` | 东洲可直接沿用的双字地名末字。新增双字姓尾也要核对人名表中 `clanEndings` 的原音。 |
| `avoid` | 选填。屏蔽生硬的连续译写，如林原的「斯克斯基」。 |
| `sharedEndings` | 选填。允许姓与名共用的惯用双字词尾，如帝国「乌斯」「努斯」。 |

普通姓名和王朝初次取姓均使用独立人名表的氏族池。草原增加词尾用 `clanSuffixes`，其余文化用 `clanEndings`。普通姓名避免姓与名整段重复或前两字相同，候选不足时仍优先保留既定亲属关系。南洋主动叠名不受影响。林原的 `derivedFeminine` 仅改变地名派生姓等未在 `feminineClans` 命中的女性展示形式，传承时仍用基本形。用户指定的姓名原样保留。

新版王朝建支和换朝使用扩充后的姓池，复国依旧先找原支。旧版路径和自行修改过人名池的文化继续使用各自的姓表。此处不锁定词库版本，扩词可能改变重新推演时的名字。

## 扩充时的检查

- `consonants` 和 `codas` 分别列出许可的辅音和词末辅音。`voicing` 只列出允许在两个元音之间浊化的对应关系。空对象表示保留原音。两端辅音都应在本文化的辅音表里。
- `roots` 按地理类型收词根，`suffixes` 按使用场景收词尾。`cvMap` 对应辅音加元音，`cvnMap` 是可选的鼻音组合，`codaMap` 负责辅音簇和韵尾转写。缺少译写时放弃该候选。人名专用的译字仍可放在人名表的 `codas` 里。
- `links.sounds` 给历史规则表中的每个家名和城名词缀标原音。当地通名如「港」可填 `null`，仍要检查汉字连读。草原同时列出和谐变体。涉及前置城名成分时，把它加入历史表同一项的 `townPrefixes`。
- `links.near` 每项是一组在中文译写中需要避开的相近字，如「里利」。组内任意两字都会匹配，勿把一整行互不相关的近音对拼成一个字符串。东洲额外用人名表 `原音=汉字` 的映射识别「野 no + 宪 nori」等异字重复。
- 由地取姓时尽量保留完整词干，东洲仍按双字姓规则处理。找不到合适的姓时回到原有姓名池。人物已有父名或指定支系时保留亲属关系，优先换可选的个人名。王朝改姓按整支检查，出现冲突保留原姓。城镇冠名依次尝试其他词缀，全部冲突时沿用原城名。
- 检查针对衔接处新增的重复。不会拆掉南洋主动构造的叠名。手工名称缺少可确认的原音时，只能按已有译写和近音组检查。词库未冻结，修改内容后同种子重新生成的名称可能变化。

## 给资料整理者的提示

请只扩充指定文化，保留 ID、字段类型和词条原序。引用资料时标明语言、时代、资料链接，并区分有据词素和架空适配。先列出存疑读音，再分别交付改动过的完整 JSON 和说明。至少给出城市取姓、家族冠名、姓名连读各三例，同时给出原音、译名和应该避免的反例。不确定的转写单列待核实。

回填后在仓库根目录运行 `npm.cmd run build:all`，再运行 `node --test tests/phono-toponymy.test.cjs tests/steppe-person-names.test.cjs tests/phonographic-person-names.test.cjs tests/historical-names.test.cjs`。
