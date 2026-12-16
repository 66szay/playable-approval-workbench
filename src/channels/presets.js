import { readPreset } from './preset-files.js';
export { scanPresets } from './preset-files.js';

const channels = {
  unity: 'Unity Ads',
  appLovin: 'AppLovin',
  ironSource: 'ironSource',
  vungle: 'Vungle',
  mintegral: 'Mintegral',
  moloco: 'Moloco',
  liftoff: 'Liftoff',
  chartboost: 'Chartboost',
  tapjoy: 'Tapjoy',
  bigoads: 'Bigo Ads',
  appier: 'Appier',
  adColony: 'AdColony',
  snapchat: 'Snapchat',
  facebook: 'Facebook (HTML)',
  facebook_split: 'Facebook (ZIP)',
  smadex: 'Smadex',
  google: 'Google',
  yandex: 'Yandex',
  mraid: 'MRAID',
  kwai: 'Kwai',
  tiktok: 'TikTok',
  'wechat-minigame': '微信小游戏',
  'douyin-minigame': '抖音小游戏',
};

export function channelLabel(id) {
  return Object.hasOwn(channels, id) ? channels[id] : id;
}

function checkChannels(engine, ids) {
  if (!Array.isArray(ids) || !ids.length) throw Error('预设未选择渠道');
  for (const id of ids) {
    if (
      typeof id !== 'string' ||
      !Object.hasOwn(channels, id) ||
      (engine !== 'cocos' && id.endsWith('-minigame'))
    )
      throw Error('预设包含当前引擎不支持的渠道 · ' + (typeof id === 'string' ? id : '无效 ID'));
  }
  if (new Set(ids).size !== ids.length) throw Error('预设渠道重复');
}

function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string') throw Error('预设文本字段无效');
  return value.trim();
}

function setting(value, fallback, validate, name) {
  const result = value ?? fallback;
  if (result !== undefined && !validate(result)) throw Error('预设配置无效 · ' + name);
  return result;
}

// A native preset may have empty legacy links even with a populated default
// store group. Logos are positional, including null slots for inherited images.
function stores(config, assets) {
  const raw = config.storeLinks?.groups;
  if (raw != null && !Array.isArray(raw)) throw Error('商店分组无效');
  const source = raw?.length ? raw : [config];
  if (source.some((g) => !g || typeof g !== 'object' || Array.isArray(g))) throw Error('商店分组无效');
  const logos = assets.storeLinkLogos;
  if (logos.slice(source.length).some(Boolean)) throw Error('商店 Logo 缺少对应语言组');
  const option = (key) =>
    setting(
      source.find((g) => g[key] != null)?.[key],
      config[key],
      (v) => Number.isFinite(v) && v >= 0 && v <= 100,
      key,
    );
  const logoSpacing = option('logoSpacing'),
    logoSize = option('logoSize'),
    groupLogoSize = logoSize ?? (logos.some(Boolean) ? 40 : undefined);
  const groups = [],
    storeLinkLogos = [];
  source.forEach((g, index) => {
    const iosLink = text(g.iosLink),
      androidLink = text(g.androidLink),
      logo = logos[index] ?? null;
    if (index && !iosLink && !androidLink && !logo) return;
    const language = index ? text(g.language) : '';
    if (index && !language) throw Error('商店分组缺少语言');
    const group = { language, iosLink, androidLink };
    if (logoSpacing !== undefined) group.logoSpacing = logoSpacing;
    if (groupLogoSize !== undefined) group.logoSize = groupLogoSize;
    groups.push(group);
    storeLinkLogos.push(logo);
  });
  assets.storeLinkLogos = storeLinkLogos;
  return {
    iosLink: groups[0].iosLink,
    androidLink: groups[0].androidLink,
    storeLinks: { enabled: true, groups },
    logoSpacing,
    logoSize,
  };
}

export async function loadPreset(item) {
  const preset = await readPreset(item);
  const { engine, config: c, assets } = preset;
  checkChannels(engine, c.selectedChannels);
  const choice = (key, options) => setting(c[key], options[0], (v) => options.includes(v), key);
  const flag = (key) => setting(c[key], false, (v) => typeof v === 'boolean', key);
  const enableCustomJs = engine !== 'html' && flag('enableCustomJs');
  const customJs = enableCustomJs ? text(c.customJs) : '';
  const bar = text(c.progressBar);
  return {
    ...preset,
    config: {
      selectedChannels: c.selectedChannels,
      ...stores(c, assets),
      compressionFormat: choice('compressionFormat', ['base64', 'base122']),
      orientation: choice('orientation', ['portrait', 'landscape']),
      progressLayout: choice('progressLayout', ['normal', 'fullscreen']),
      progressBar: bar === 'default' ? 'classic' : bar || 'none',
      bottomOffset: setting(c.bottomOffset, 20, Number.isFinite, 'bottomOffset'),
      compressBody: engine !== 'html' && flag('compressBody'),
      compressImages: flag('compressImages'),
      compressQuality: setting(c.compressQuality, 80, Number.isFinite, 'compressQuality'),
      enableMeshOptimizer: engine === 'cocos' && flag('enableMeshOptimizer'),
      enableStartupOptimizer: engine === 'cocos' && flag('enableStartupOptimizer'),
      useGameImage: false,
      enableCustomJs,
      customJs,
      wechatAppId: text(c.wechatAppId),
      douyinAppId: text(c.douyinAppId),
      applovinTracking: true,
    },
  };
}

// Match the forward page's multipart fallback while retaining the full sourceName.
function multipartName(name) {
  if (!/[^\x00-\xff]/.test(name)) return name;
  const dot = name.lastIndexOf('.');
  const suffix = dot > 0 ? name.slice(dot) : '';
  const base = (dot > 0 ? name.slice(0, dot) : name)
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');
  return (base || 'file') + (/[^\x00-\xff]/.test(suffix) ? '' : suffix.replace(/[^\w.]/g, ''));
}

export function buildForm(preset, file, packageName, password) {
  const { engine, config: c, assets } = preset;
  if (!(engine === 'cocos' ? /\.zip$/i : /\.html?$/i).test(file.name)) throw Error('源文件与预设引擎不匹配');
  if (!file.size || file.size > 15 * 1024 * 1024) throw Error('源文件为空或超过 15 MiB');
  const name = text(packageName);
  if (!name || name.length > 80) throw Error('请填写 1 至 80 个字符的包名');
  const data = new FormData();
  const attach = (key, blob) => {
    if (blob) data.append(key, blob, multipartName(blob.name));
  };
  attach('file', file);
  // Explicit allowlist: never upload local paths, arbitrary preset properties,
  // credentials from disk, or unrelated files from the preset directory.
  const fields = {
    sourceName: file.name,
    engine,
    channels: JSON.stringify(c.selectedChannels),
    compressionFormat: c.compressionFormat,
    packageName: name,
    iosLink: c.iosLink,
    androidLink: c.androidLink,
    storeLinks: JSON.stringify(c.storeLinks),
    forwardPassword: text(password),
    orientation: c.orientation,
    progressLayout: c.progressLayout,
    progressBar: c.progressBar === 'none' ? '' : c.progressBar,
    bottomOffset: c.bottomOffset,
    compressBody: c.compressBody,
    compressImages: c.compressImages,
    compressQuality: c.compressQuality,
    useGameImage: false,
    enableCustomJs: c.enableCustomJs,
    customJs: c.customJs,
    wechatAppId: c.wechatAppId,
    douyinAppId: c.douyinAppId,
    applovinTracking: true,
    logoSpacing: c.logoSpacing,
    logoSize: c.logoSize,
  };
  if (engine === 'cocos') {
    fields.enableMeshOptimizer = c.enableMeshOptimizer;
    fields.enableStartupOptimizer = c.enableStartupOptimizer;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) data.append(key, String(value));
  }
  attach('loadingImage', assets.loadingImage);
  assets.storeLinkLogos.forEach((blob, index) => attach('storeLinkLogo_' + index, blob));
  attach('kwaiLoadingImage', assets.kwaiLoadingImage);
  if (c.enableCustomJs) attach('customJsFile', assets.customJsFile);
  return data;
}
