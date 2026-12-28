# OpenGod 的 Mac 升级与辅助功能权限

适用于 0.3.2 起的本地打包流程。当前安装可继续运行。升级检查不更改钥匙串、系统信任或辅助功能授权，也不会安装、启动或替换应用。

## 为什么升级会提示重新授权

0.3.1 及此前的本地包用临时签名，系统记录可能绑定某次构建的代码哈希。重编译后，即使开关显示已打开，也可能无法读取通知。首次迁移到开发者签名版可能需要重新确认授权。已有临时签名版不能直接通过后续的升级兼容性检查。

Apple 说明了系统如何通过[指定要求识别不同版本](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)。OpenGod 检查新旧包是否能相互满足要求。签名检查只能验证兼容性，最终权限以当前 Mac 的实际读取结果为准。

## 已有证书时如何打包

在打包机钥匙串中保留可用的 Apple Development 或 Developer ID Application 身份及对应私钥。用下面的命令查看可用身份。选定一个身份，把 40 位证书指纹放在本次终端的环境变量 OPENGOD_MAC_SIGN_IDENTITY 中。不要将证书文件、私钥或密码放进仓库或安装包。

```sh
security find-identity -v -p codesigning
```

首次迁移或首次安装时运行下面的命令。生成后手动将签名版放在固定位置。旧版退出后再启动新版。若授权提示仍在，按工作台说明选择当前应用并允许辅助功能。不要反复清除系统权限。

```sh
npm run package:mac:signed
```

后续升级时保留旧版，用它作为校验基准。将下方路径替换为当前实际安装位置。

```sh
OPENGOD_MAC_PREVIOUS_APP="/Applications/OpenGod.app" npm run package:mac:upgrade
```

新旧应用的标识必须都是 `local.opengod.desktop`，两者必须通过系统深度签名校验，签名来源须满足 Apple 证书条件，并且双方的指定要求必须相互兼容。升级命令缺少基准、证书不可用、签名损坏或任一方向不匹配都会中止，不能用临时签名顶替。需要单独检查两个已存在的包时可运行下面的命令。

```sh
npm run package:mac:verify -- "/Applications/OpenGod.app" "/path/to/new/OpenGod.app"
```

上述打包命令默认生成轻量版。包含可选组件的构建可显式执行 `npm run package:mac -- --signed --upgrade` 并提供同样的两个环境变量。仅签署 OpenGod 和自有通知读取程序，保留 Node 和其他第三方组件原有签名。这套流程不包含公证、上传或发行。

## 没有证书时

不指定证书及旧版本时，`npm run package:mac:lite` 和 `npm run package:mac` 只生成临时签名的 OpenGod Preview.app。它使用独立标识 `local.opengod.desktop.preview`，压缩包名含 preview。不要拿它覆盖日常版本。预览版仍使用相同的本地服务端口和数据目录，不能与日常版同时启动。预览版升级仍可能要求重新授权。

## 实机验收

1. 在旧签名版本的「主动发现」里确认已连接，记录当前系统权限状态。
2. 运行升级预检，保留旧应用和未完成事项。等在途任务结束后退出旧版本，再切换到新版。
3. 不重新授权，检查工作台权限引导是否消失，点击「立即检查」确认仍显示已连接，再等一条正常的新通知。卡片数量为零不能单独证明权限失效。
4. 若仍提示待授权，先核对正在运行的版本和安装路径。保留旧版并暂停替换，不自动重置权限。
