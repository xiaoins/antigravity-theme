import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readWeProjectJsonSync,
  parseWeProjectProperties,
  sanitizeWeLabelHtml,
  parseWeConditionAst,
  evaluateWeCondition,
  hexToWeColor,
  weColorToHex,
  normalizePropertyValues,
  buildWeApplyPropertiesPayload,
} from '../src/daemon/wallpaper-we-properties.mjs';

const MODULE_PATH = path.resolve(import.meta.dirname, '..', 'src', 'daemon', 'wallpaper-we-properties.mjs');

test('静态安全与体积红线：0 innerHTML / 0 eval / 0 new Function / <= 800 行 <= 40,960 B / 无 BOM + LF', () => {
  const buf = fs.readFileSync(MODULE_PATH);
  const src = buf.toString('utf8');
  const lines = src.split('\n');

  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, '禁止 UTF-8 BOM');
  assert.equal(src.includes('\r'), false, '必须为 LF 行尾');
  assert.ok(lines.length <= 800, `行数超限：${lines.length} > 800`);
  assert.ok(buf.length <= 40960, `字节数超限：${buf.length} > 40960`);

  assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b/.test(src), false, '严禁出现 innerHTML / outerHTML / insertAdjacentHTML');
  assert.equal(/\beval\s*\(/.test(src), false, '严禁调用 eval()');
  assert.equal(/\bnew\s+Function\b/.test(src), false, '严禁调用 new Function');
});

test('安全 HTML 清洗与中英双语段落提取（零 innerHTML）', () => {
  const sample = '<hr/><p><big>Audio Visualization<br/>音频可视化</big></p>';
  const zhRes = sanitizeWeLabelHtml(sample, 'zh-CN');
  assert.equal(zhRes.isDivider, true);
  assert.equal(zhRes.label, '音频可视化');
  assert.equal(zhRes.bilingual.zh, '音频可视化');
  assert.equal(zhRes.bilingual.en, 'Audio Visualization');
  assert.deepEqual(zhRes.bilingual.segments, ['Audio Visualization', '音频可视化']);

  const twRes = sanitizeWeLabelHtml(sample, 'zh-TW');
  assert.equal(twRes.label, '音频可视化');

  const enRes = sanitizeWeLabelHtml(sample, 'en');
  assert.equal(enRes.isDivider, true);
  assert.equal(enRes.label, 'Audio Visualization');

  const jaRes = sanitizeWeLabelHtml(sample, 'ja');
  assert.equal(jaRes.label, 'Audio Visualization');

  // 危险脚本/样式/图片/链接剥离与实体解码
  const xss1 = '<script>alert(1)</script><style>body{display:none}</style>Safe &amp; &lt;Clean&gt; &quot;Title&quot; &#39;OK&#39;&nbsp;!';
  const clean1 = sanitizeWeLabelHtml(xss1, 'en');
  assert.equal(clean1.label, 'Safe & <Clean> "Title" \'OK\' !');
  assert.equal(clean1.label.includes('alert'), false);
  assert.equal(clean1.label.includes('display:none'), false);

  const xss2 = '<img src=x onerror=alert(1)><a href="javascript:alert(2)">Clock Style<br>时钟样式</a>';
  const clean2Zh = sanitizeWeLabelHtml(xss2, 'zh-CN');
  const clean2En = sanitizeWeLabelHtml(xss2, 'en');
  assert.equal(clean2Zh.label, '时钟样式');
  assert.equal(clean2En.label, 'Clock Style');
  assert.equal(clean2Zh.text.includes('javascript:'), false);
  assert.equal(clean2Zh.text.includes('onerror'), false);

  // 嵌套畸形脚本标签、普通比较符与单段原样返回
  const nested = '<scr<script>ipt>alert(1)</script>Bloom Intensity';
  assert.equal(sanitizeWeLabelHtml(nested, 'zh-CN').label, 'Bloom Intensity');
  assert.equal(sanitizeWeLabelHtml('Scale (1 < 2)', 'en').label, 'Scale (1 < 2)');

  const singleZh = sanitizeWeLabelHtml('<b>粒子密度</b>', 'en');
  assert.equal(singleZh.label, '粒子密度');
  assert.equal(singleZh.isDivider, false);

  const hrOnly = sanitizeWeLabelHtml('<hr>', 'zh-CN');
  assert.equal(hrOnly.isDivider, true);
  assert.equal(hrOnly.label, '');
});

test('零 eval 递归下降 AST 条件求值器：真实 WE 复杂表达式与安全拦截', () => {
  // 1) 真实 WE 复杂表达式（同时验证 flat map 与 WE { value } 包装格式）
  const values = {
    clock: true,
    style: '1',
    hide: false,
    mode: '2',
    a: true,
    b: false,
    c: true,
    gain: 0.75,
  };
  const wrappedValues = {
    clock: { value: true },
    style: { value: '1' },
    hide: { value: false },
    mode: { value: '2' },
    a: { value: true },
    b: { value: false },
    c: { value: true },
  };

  const ast = parseWeConditionAst('clock.value == true && style.value != "0"');
  assert.equal(ast.type, 'Logical');
  assert.equal(ast.operator, '&&');

  assert.equal(evaluateWeCondition('clock.value == true && style.value != "0"', values), true);
  assert.equal(evaluateWeCondition('clock.value == true && style.value != "0"', wrappedValues), true);
  assert.equal(evaluateWeCondition('clock.value == true && style.value != "0"', { ...values, style: '0' }), false);

  assert.equal(evaluateWeCondition('!hide.value', values), true);
  assert.equal(evaluateWeCondition('!hide.value', { hide: true }), false);

  assert.equal(evaluateWeCondition('mode.value >= 2', values), true);
  assert.equal(evaluateWeCondition('mode.value >= 2', { mode: '1' }), false);
  assert.equal(evaluateWeCondition('mode.value < 2', { mode: 1 }), true);

  assert.equal(evaluateWeCondition('!mode.value || mode.value == "2"', { mode: '2' }), true);
  assert.equal(evaluateWeCondition('!mode.value || mode.value == "2"', { mode: '' }), true);
  assert.equal(evaluateWeCondition('!mode.value || mode.value == "2"', { mode: '1' }), false);

  assert.equal(evaluateWeCondition('(a.value && b.value) || c.value', values), true);
  assert.equal(evaluateWeCondition('(a.value && b.value) || c.value', { a: true, b: false, c: false }), false);
  assert.equal(evaluateWeCondition('gain >= 0.5 && gain <= 1', values), true);

  // 2) 空条件返回 true
  assert.equal(evaluateWeCondition('', values), true);
  assert.equal(evaluateWeCondition('   ', values), true);
  assert.equal(evaluateWeCondition(null, values), true);

  // 3) 语法错误：非严格模式安全降级为 true 并产出 warning，严格模式抛出异常
  const syntaxWarnings = [];
  assert.equal(evaluateWeCondition('mode.value ==', values, { warnings: syntaxWarnings }), true);
  assert.equal(syntaxWarnings.length, 1);
  assert.throws(() => evaluateWeCondition('mode.value ==', values, { strict: true }), /Unexpected end/);

  // 4) 原型链注入严格拦截（解析直接抛错，求值 fail-closed 返回 false）
  for (const evil of [
    '__proto__.polluted == true',
    'a.constructor.name == "Object"',
    'prototype.toString != ""',
    'a.__proto__.toString == 1',
  ]) {
    assert.throws(() => parseWeConditionAst(evil), (err) => err && err.code === 'WE_COND_FORBIDDEN_PROP');
    const secWarnings = [];
    assert.equal(evaluateWeCondition(evil, values, { warnings: secWarnings }), false);
    assert.equal(secWarnings.length, 1);
    assert.throws(() => evaluateWeCondition(evil, values, { strict: true }), (err) => err && err.code === 'WE_COND_FORBIDDEN_PROP');
  }

  // 5) 超长与超深嵌套表达式 fail-closed 防御
  const tooLong = 'a.value && '.repeat(80) + 'b.value';
  assert.throws(() => parseWeConditionAst(tooLong), (err) => err && err.code === 'WE_COND_TOO_LONG');
  assert.equal(evaluateWeCondition(tooLong, values), false);

  const tooDeep = '('.repeat(40) + 'a.value' + ')'.repeat(40);
  assert.throws(() => parseWeConditionAst(tooDeep), (err) => err && err.code === 'WE_COND_TOO_DEEP');
  assert.equal(evaluateWeCondition(tooDeep, values), false);
});

test('hexToWeColor <-> weColorToHex 双向无损转换（全 256 通道遍历 + 典型样本）', () => {
  assert.equal(hexToWeColor('#000000'), '0 0 0');
  assert.equal(hexToWeColor('#ffffff'), '1 1 1');
  assert.equal(hexToWeColor('#FF0000'), '1 0 0');
  assert.equal(hexToWeColor('#0f8'), '0 1 0.533333');
  assert.equal(weColorToHex('0 0 0'), '#000000');
  assert.equal(weColorToHex('1 1 1'), '#ffffff');
  assert.equal(weColorToHex('1 0.501961 0'), '#ff8000');
  assert.equal(weColorToHex('1.5 -0.2 0.5'), '#ff0080');

  // 完整覆盖 0..255 每一级灰度与非对称 RGB 通道的无损往返
  for (let c = 0; c <= 255; c++) {
    const r = c.toString(16).padStart(2, '0');
    const g = ((c * 7) & 0xff).toString(16).padStart(2, '0');
    const b = ((255 - c) & 0xff).toString(16).padStart(2, '0');
    const hex = `#${r}${g}${b}`;
    const weRgb = hexToWeColor(hex);
    assert.equal(weColorToHex(weRgb), hex, `往返失真: ${hex} -> ${weRgb}`);
  }

  assert.throws(() => hexToWeColor('not-a-color'));
  assert.throws(() => weColorToHex('0.5 0.5'));
  assert.equal(hexToWeColor('zzz', '0 0 0'), '0 0 0');
  assert.equal(weColorToHex('invalid', '#112233'), '#112233');
});

test('脱敏多类型真实风格 project.json 全类型解析、order 稳定排序、归一化与 applyProperties 载荷生成', () => {
  const sampleProject = {
    title: 'Neon Rain Sanctuary',
    type: 'scene',
    general: {
      properties: {
        // 故意打乱顺序测试按 order 稳定排序
        custom_bg: {
          order: 120,
          type: 'file',
          fileType: 'image',
          text: 'Custom Background<br/>自定义背景图',
          value: '',
          condition: 'bg_mode.value == "1"',
        },
        scene_tex: {
          order: 121,
          type: 'scenetexture',
          text: 'Overlay Texture<br/>叠加贴图',
          value: 'textures/overlay.tex',
        },
        music_dir: {
          order: 122,
          type: 'directory',
          text: 'Slideshow Folder<br/>轮播目录',
          value: '',
        },
        shortcut_toggle: {
          order: 130,
          type: 'usershortcut',
          text: 'Toggle Clock Shortcut<br/>切换时钟快捷键',
        },
        section_audio: {
          order: 100,
          type: 'group',
          text: '<hr/><p><big>Audio Visualization<br/>音频可视化</big></p>',
        },
        audio_enable: {
          order: 101,
          type: 'bool',
          text: 'Enable Audio<br/>开启音频响应',
          value: true,
        },
        audio_gain: {
          order: 102,
          type: 'slider',
          text: 'Sensitivity<br/>灵敏度',
          min: 0,
          max: 2,
          fraction: true,
          precision: 2,
          step: 0.05,
          value: 1.25,
          condition: 'audio_enable.value == true',
        },
        bg_mode: {
          order: 103,
          type: 'combo',
          text: 'Background Mode<br/>背景模式',
          value: '1',
          options: [
            { label: 'Default<br/>默认', value: '0' },
            { label: 'Custom Image<br/>自定义图片', value: '1' },
            { label: 'Dynamic<br/>动态', value: '2' },
          ],
        },
        quality_tier: {
          order: 104,
          type: 'combo',
          text: 'Quality Tier<br/>画质档位',
          value: 2,
          options: [
            { label: 'Low<br/>低', value: 1 },
            { label: 'High<br/>高', value: 2 },
          ],
        },
        accent_color: {
          order: 105,
          type: 'color',
          text: 'Accent Color<br/>主题强调色',
          value: '0.501961 0.25098 1',
        },
        greeting_text: {
          order: 106,
          type: 'textinput',
          text: 'Greeting<br/>问候语',
          value: 'Hello Prism',
        },
        info_note: {
          order: 110,
          type: 'text',
          text: '<hr/>Made for testing',
        },
        // 无 type 条目稳健归类：文本说明 / 布尔 / 滑块 / 颜色 / 文本输入
        typeless_divider: {
          order: 140,
          text: '<hr/>Advanced<br/>高级选项',
        },
        typeless_flag: {
          order: 141,
          text: 'Typeless Flag',
          value: true,
        },
        typeless_num: {
          order: 142,
          text: 'Typeless Slider',
          min: 10,
          max: 50,
          value: 25,
        },
        typeless_color: {
          order: 143,
          text: 'Typeless Color',
          value: '1 0 0.501961',
        },
        // 相同 order 测试稳定排序，及无 order 排末尾
        tie_first: {
          order: 150,
          type: 'textinput',
          text: 'Tie First',
          value: 'A',
        },
        tie_second: {
          order: 150,
          type: 'textinput',
          text: 'Tie Second',
          value: 'B',
        },
        no_order_tail: {
          type: 'bool',
          text: 'Tail Flag',
          value: false,
        },
        schemecolor: {
          order: 0,
          type: 'color',
          text: 'Scheme Color',
          value: '0 0 0',
        },
      },
    },
  };

  const schemaZh = parseWeProjectProperties(sampleProject, { lang: 'zh-CN' });
  assert.equal(schemaZh.title, 'Neon Rain Sanctuary');
  assert.equal(schemaZh.wallpaperType, 'scene');

  // 校验 order 稳定排序顺序
  const keys = schemaZh.properties.map((p) => p.key);
  assert.equal(keys[0], 'schemecolor');
  assert.equal(keys[1], 'section_audio');
  assert.equal(keys.indexOf('tie_first') < keys.indexOf('tie_second'), true);
  assert.equal(keys[keys.length - 1], 'no_order_tail');

  // 校验双语标签、分割线、slider、combo 原始类型与无 type 归类
  assert.equal(schemaZh.byKey.section_audio.isDivider, true);
  assert.equal(schemaZh.byKey.section_audio.label, '音频可视化');
  assert.equal(schemaZh.byKey.audio_gain.min, 0);
  assert.equal(schemaZh.byKey.audio_gain.max, 2);
  assert.equal(schemaZh.byKey.audio_gain.step, 0.05);
  assert.equal(schemaZh.byKey.audio_gain.precision, 2);
  assert.equal(schemaZh.byKey.audio_gain.condition, 'audio_enable.value == true');

  assert.strictEqual(schemaZh.byKey.bg_mode.value, '1');
  assert.strictEqual(typeof schemaZh.byKey.bg_mode.value, 'string');
  assert.strictEqual(schemaZh.byKey.bg_mode.options[1].value, '1');
  assert.strictEqual(schemaZh.byKey.bg_mode.options[1].label, '自定义图片');
  assert.strictEqual(schemaZh.byKey.quality_tier.value, 2);
  assert.strictEqual(typeof schemaZh.byKey.quality_tier.value, 'number');
  assert.equal(schemaZh.byKey.accent_color.value, '#8040ff');
  assert.equal(schemaZh.byKey.custom_bg.fileType, 'image');

  assert.equal(schemaZh.byKey.typeless_divider.type, 'text');
  assert.equal(schemaZh.byKey.typeless_divider.isDivider, true);
  assert.equal(schemaZh.byKey.typeless_flag.type, 'bool');
  assert.equal(schemaZh.byKey.typeless_num.type, 'slider');
  assert.equal(schemaZh.byKey.typeless_color.type, 'color');
  assert.equal(schemaZh.byKey.typeless_color.value, '#ff0080');

  // 英文界面提取验证
  const schemaEn = parseWeProjectProperties(sampleProject, { lang: 'en' });
  assert.equal(schemaEn.byKey.section_audio.label, 'Audio Visualization');
  assert.equal(schemaEn.byKey.bg_mode.options[1].label, 'Custom Image');

  // 归一化与 applyProperties 载荷验证
  const rawUserInput = {
    audio_enable: 'false',
    audio_gain: 99, // 应钳制到 max=2
    bg_mode: 2, // 传入数字 2，应还原为 combo 原始字符串 '2'
    quality_tier: '1', // 传入字符串 '1'，应还原为 combo 原始数字 1
    accent_color: '#ff8000',
    greeting_text: 'Prism\0Safe',
    section_audio: 'should-be-filtered',
    info_note: 'should-be-filtered',
    shortcut_toggle: 'should-be-filtered',
    typeless_divider: 'should-be-filtered',
    unknown_extra_key: 123,
  };

  const normalized = normalizePropertyValues(schemaZh, rawUserInput);
  assert.equal(normalized.audio_enable, false);
  assert.equal(normalized.audio_gain, 2);
  assert.strictEqual(normalized.bg_mode, '2');
  assert.strictEqual(normalized.quality_tier, 1);
  assert.equal(normalized.accent_color, '#ff8000');
  assert.equal(normalized.greeting_text, 'PrismSafe');
  assert.equal('section_audio' in normalized, false);
  assert.equal('info_note' in normalized, false);
  assert.equal('shortcut_toggle' in normalized, false);
  assert.equal('typeless_divider' in normalized, false);
  assert.equal('unknown_extra_key' in normalized, false);

  const payload = buildWeApplyPropertiesPayload(schemaZh, rawUserInput);
  assert.equal(payload.accent_color, '1 0.501961 0');
  assert.equal(payload.schemecolor, '0 0 0');
  assert.strictEqual(payload.bg_mode, '2');
  assert.strictEqual(payload.quality_tier, 1);
  assert.equal(payload.audio_enable, false);
  assert.equal(payload.audio_gain, 2);
  assert.equal('section_audio' in payload, false);
  assert.equal('info_note' in payload, false);
  assert.equal('shortcut_toggle' in payload, false);
  assert.equal('typeless_divider' in payload, false);
});

test('readWeProjectJsonSync：BOM 兼容、单 FD 体积上限保护与符号链接拒绝', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-we-props-'));
  t.after(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  const bomFile = path.join(tmpDir, 'project.json');
  const content = JSON.stringify({
    title: 'BOM Test',
    type: 'scene',
    general: {
      properties: {
        bloom: { order: 1, type: 'bool', text: 'Bloom<br/>泛光', value: true },
      },
    },
  });
  fs.writeFileSync(bomFile, `\uFEFF${content}`, 'utf8');

  const parsed = readWeProjectJsonSync(bomFile);
  assert.equal(parsed.title, 'BOM Test');

  const schemaFromPath = parseWeProjectProperties(bomFile, { lang: 'zh-CN' });
  assert.equal(schemaFromPath.byKey.bloom.label, '泛光');
  assert.equal(schemaFromPath.byKey.bloom.value, true);

  // maxBytes 限制拦截
  assert.throws(() => readWeProjectJsonSync(bomFile, { maxBytes: 16 }), /exceeds maxBytes/);

  // 符号链接拒绝（Windows 无特权创建 symlink 时跳过该子断言）
  const linkPath = path.join(tmpDir, 'link-project.json');
  let symlinkCreated = false;
  try {
    fs.symlinkSync(bomFile, linkPath);
    symlinkCreated = true;
  } catch {}
  if (symlinkCreated) {
    assert.throws(() => readWeProjectJsonSync(linkPath), /symbolic link/i);
  }
});

test('UI 精修：ui_browse_properties_scheme_color 友好双语映射 + 过滤无字纯 img/链接展示条目保留 hr 分割线', () => {
  const sample = {
    title: 'Label Polish',
    type: 'scene',
    general: {
      properties: {
        schemecolor: { order: 1, type: 'color', text: 'ui_browse_properties_scheme_color', value: '0.2 0.4 0.8' },
        ui_browse_properties_scheme_color: { order: 2, type: 'color', value: '0.1 0.2 0.3' },
        banner_img_only: { order: 3, type: 'text', text: '<img src="file://C:/Users/demo/banner.png"/><a href="https://example.com"></a>   ' },
        bool_img_placeholder: { order: 4, type: 'bool', text: '<img src="file:///C:/Users/asus/Desktop/sep.png"/>', value: false },
        color_link_placeholder: { order: 5, type: 'color', text: '<a href="https://example.com"> </a>', value: '1 1 1' },
        pure_hr: { order: 6, type: 'text', text: '<hr/>' },
        img_with_caption: { order: 7, type: 'text', text: '<img src="x.png"/>提示信息' },
      },
    },
  };

  const zh = parseWeProjectProperties(sample, { lang: 'zh-CN' });
  assert.equal(zh.byKey.schemecolor.label, '主题配色');
  assert.equal(zh.byKey.ui_browse_properties_scheme_color.label, '主题配色');
  assert.equal(zh.byKey.banner_img_only, undefined, '无真实可读文字的纯 img/链接展示项必须被过滤');
  assert.equal(zh.byKey.bool_img_placeholder, undefined, 'bool 型纯 img 占位项必须被过滤');
  assert.equal(zh.byKey.color_link_placeholder, undefined, 'color 型纯空链接占位项必须被过滤');
  assert.equal(Boolean(zh.byKey.pure_hr?.isDivider), true, '分割线 <hr/> 必须保留');
  assert.equal(zh.byKey.img_with_caption.label, '提示信息');

  const en = parseWeProjectProperties(sample, { lang: 'en' });
  assert.equal(en.byKey.schemecolor.label, 'Scheme Color');
  assert.equal(en.byKey.ui_browse_properties_scheme_color.label, 'Scheme Color');
});

test('Wave L P0 回归：过滤超 64 字符键、HTML 标签键与 type=text，严禁进入 applyProperties 载荷', () => {
  const props = {
    valid_toggle: { order: 1, type: 'bool', text: 'Valid Toggle', value: true },
    pure_text_note: { order: 2, type: 'text', text: 'Readme Note' },
    '<img src="banner.png">': { order: 3, type: 'bool', text: 'Banner', value: true },
    'imgsrchttps://example.com/a': { order: 4, type: 'bool', text: 'Link', value: true },
  };
  props['k'.repeat(65)] = { order: 5, type: 'bool', text: 'Too Long Key', value: true };

  const parsed = parseWeProjectProperties({ title: 'Huge', type: 'scene', general: { properties: props } });
  assert.ok(parsed.byKey.valid_toggle);
  assert.ok(parsed.byKey.pure_text_note);
  assert.equal(parsed.byKey['<img src="banner.png">'], undefined);
  assert.equal(parsed.byKey['imgsrchttps://example.com/a'], undefined);
  assert.equal(parsed.byKey['k'.repeat(65)], undefined);

  const applyPayload = buildWeApplyPropertiesPayload(parsed, {
    valid_toggle: false,
    pure_text_note: 'injected',
    '<img src="banner.png">': true,
    ['k'.repeat(65)]: true,
  });
  assert.deepEqual(applyPayload, { valid_toggle: false });
});
