/**
 * NetProtoGen 内部配置（不在界面显示，不对外暴露修改入口）
 */
'use strict';

module.exports = {
    // GitLab Wiki 对应的 git 仓库地址。
    // 留空时根据传入的 wiki 地址自动推导：
    //   http://host/group/proj/-/wikis/Page  =>  http://host/group/proj.wiki.git
    gitRepoUrl: '',

    // 拉取下来的仓库存放目录（相对本模块目录）
    workspaceDir: 'workspace',

    // wiki 地址中用于定位页面 slug 的标记
    wikiPathMarker: '/-/wikis/'
};
