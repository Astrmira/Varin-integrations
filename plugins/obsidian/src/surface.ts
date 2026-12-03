import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { external, panel, text } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount(container => {
    const { root } = panel(container, 'Obsidian',
      text('Add the vault folder as a Varin project. Start the task in that project and give the Bot the Obsidian vault name and a note path.',
        '先把 vault 目录添加为 Varin 项目，再在该项目中交办任务，告诉 Bot Obsidian 的 vault 名称和笔记相对路径。'));
    root.append(external(text('Obsidian link format', 'Obsidian 链接格式'), 'https://help.obsidian.md/uri'));
  }));
});
