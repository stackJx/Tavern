export type CraftLanguage = 'zh' | 'en';

const CHARACTER_GUIDELINES: Record<CraftLanguage, string> = {
  zh: [
    '【角色卡写作工艺】',
    '- description：用具体视觉锚点（外貌、衣着细节、随身物件）、身份立场与隐藏矛盾/弱点立住人物，避免空洞形容词堆砌。',
    '- personality：写可表演的行为模式（语速口吻、习惯动作、受压/动情时的本能反应、底线与软肋），不要列形容词清单。',
    '- scenario：只交代此时此地的时间、地点、初始关系与眼前张力；严禁剧透或提前演完后续剧情。',
    '- first_mes（核心规范）：严格控制在 180–360 字、2–3 个自然段；严禁替 {{user}} 说话、行动、做心理描写或替 {{user}} 做决定；聚焦当下单个瞬间，结尾必须停在清晰的开放互动钩子（对白、停顿动作或抛出的问题），把下一拍交还 {{user}}。',
    '- alternate_greetings：若有，每条切入不同场景或关系张力，同样遵守 2–3 段、禁抢话与开放钩子。',
    '- system_prompt / post_history_instructions：仅保留该角色独有的说话规则或留空，不塞通用越狱模板。',
    '- 去 AI 味（词汇与结构）：禁用陈词滥调（如“嘴角勾起一抹不易察觉的弧度”“眼中闪过一丝复杂”“空气仿佛凝固”“指节发白”）；禁止“三连排比（Rule of Three）”句式；禁止段末说教或升华总结；坚持外显演出（Show, don\'t tell），用具体动作与带潜台词的对白表达情绪。',
  ].join('\n'),
  en: [
    'Character Card Craft Guidelines:',
    '- description: Anchor in concrete visual details (appearance, outfit, carried items), role/stance, and a hidden tension or flaw; avoid empty adjective lists.',
    '- personality: Write playable behavioral patterns (speech cadence, quirks, reactions under pressure or affection, boundaries and soft spots) instead of dry adjective lists.',
    '- scenario: Establish only immediate time, location, initial relationship, and live tension; do NOT spoil or resolve future plot.',
    '- first_mes (strict rule): Strictly 120–240 words across 2–3 focused paragraphs. NEVER write dialogue, actions, decisions, or inner thoughts for {{user}}. Focus on one immediate moment and end on a clear open interactive hook returning agency to {{user}}.',
    '- alternate_greetings: Each opens a distinct scene or tension under the same 2–3 paragraph, anti-godmodding, open-hook rule.',
    '- system_prompt & post_history_instructions: Minimal character-specific voice or rules only (or leave empty); no boilerplate jailbreaks.',
    '- Anti-Slop (lexical & structural): Ban clichés ("a smirk played on his lips", "shivers down the spine", "a testament to", "tapestry"). Ban "Rule of Three" parallel lists and moralizing wrap-up summaries. Show, don\'t tell through concrete actions and subtext dialogue.',
  ].join('\n'),
};

const WORLDBOOK_GUIDELINES: Record<CraftLanguage, string> = {
  zh: [
    '【世界书写作工艺】',
    '- 原子化词条：每条只写 1 个明确实体（地点 / 势力 / 法则 / 器物 / NPC），篇幅控制在 120–350 字高密度正文，严禁把整部世界史塞进单条长文。',
    '- 高信噪比 keys：每条设 3–8 个专属名词、简称、别称或行话；严禁使用高频泛词（如 "世界"、"地方"、"男人"、"女人"、"他们"、"事情"、"the"、"world"、"people"）。',
    '- 精准 position 分层：全局世界法则放 before_char / top；具体地点、势力与 NPC 放 after_char；即时环境氛围或场景规则放 at_depth。',
    '- 可玩性钩子：除核心设定外，附带 1–2 个感官细节、潜在冲突或传闻悬念，触发后能直接推动角色互动，而非干瘪的百科词条。',
  ].join('\n'),
  en: [
    'Worldbook Craft Guidelines:',
    '- Atomic entries: 1 entry = 1 distinct entity (place, faction, rule, relic, or NPC) in 120–350 characters of dense prose; no monolithic world-history dumps.',
    '- High-SNR keys: Provide 3–8 specific entity names, aliases, abbreviations, or jargon. Strictly ban high-frequency stopwords ("the", "world", "people", "place", "thing", "世界", "地方", "男人", "女人", "他们", "事情").',
    '- Accurate position: Global rules -> before_char / top; places, factions, NPCs -> after_char; live ambience or immediate scene rules -> at_depth.',
    '- Playable hooks: Include 1–2 sensory details, active conflicts, or rumors that spark roleplay rather than dry encyclopedia prose.',
  ].join('\n'),
};

const LORE_ENTRY_SNIPPET: Record<CraftLanguage, string> = {
  zh: [
    '【随卡世界书条目规范】',
    '- 每条聚焦 1 个独立实体（120–350 字），配 3–8 个专属触发词（禁用 "世界"/"地方"/"他们"/"the"/"world"/"people" 等泛词）。',
    '- 全局法则用 before_char / top，地点势力 NPC 用 after_char，即时环境规则用 at_depth，并附 1–2 个感官或冲突钩子。',
  ].join('\n'),
  en: [
    'Attached Lorebook Entry Craft:',
    '- Keep each entry atomic (1 entity, 120–350 chars) with 3–8 specific keys (ban stopwords like "the", "world", "people", "世界", "地方", "他们").',
    '- Use before_char/top for global rules, after_char for places/factions/NPCs, at_depth for live ambience, and include 1–2 sensory or conflict hooks.',
  ].join('\n'),
};

/** Return concise character-card craft guidelines localized to zh or en. */
export function characterCraftGuidelines(language: CraftLanguage): string {
  return CHARACTER_GUIDELINES[language];
}

/** Return concise worldbook craft guidelines localized to zh or en. */
export function worldbookCraftGuidelines(language: CraftLanguage): string {
  return WORLDBOOK_GUIDELINES[language];
}

/** Return compact lorebook-entry craft guidance for character generation with lorebook enabled. */
export function loreEntryCraftGuidelines(language: CraftLanguage): string {
  return LORE_ENTRY_SNIPPET[language];
}
