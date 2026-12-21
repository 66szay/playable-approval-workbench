import { checkSource } from './plan.js';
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

export async function loadPreset(item, engine) {
  if (!['cocos', 'unity', 'html'].includes(engine)) throw Error('请选择构建来源以确定引擎');
  if (item.engine !== 'universal' && item.engine !== engine) throw Error('预设与所选引擎不匹配');
  return { ...(await readPreset(item)), engine };
}

export function buildForm(preset, file) {
  checkSource(file, preset.engine);
  if (!preset.file?.size) throw Error('请选择打包预设 JSON 文件');
  const data = new FormData();
  data.append('engine', preset.engine);
  data.append('file', file);
  data.append('preset', preset.file);
  return data;
}
