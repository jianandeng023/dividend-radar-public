"use client";

import { Modal } from "./Modal";

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="股息雷达" titleId="help-dialog-title" kicker="使用帮助" onClose={onClose}>
      <div className="help-list"><p><strong>为什么用股息率定档位：</strong>价格会随市场波动，历史分红可以作为设定计划的参考。设定目标股息率后，系统用「历史估算每股分红 ÷ 目标股息率」反算参考买入价，也可以按预期价格反算目标股息率。</p><p>每股分红由系统按历史已披露数据估算，未来分红并不保证延续。估算值保留两位小数，每次刷新更新，无需手动填写；分红变化时反算出的执行价也会跟着变。</p><p>达到档位后，提醒会保存在提醒中心；在「设置 → 通知渠道」里配置外部渠道并发送测试提醒，关掉网页也能收到。浏览器提醒只是网页开着时的补充。</p><p>提醒是待处理的任务：可以标记已执行、忽略，或留在待处理列表稍后处理。</p></div>
      <div className="modal-actions"><button className="primary-button" type="button" onClick={onClose}>知道了</button></div>
    </Modal>
  );
}
