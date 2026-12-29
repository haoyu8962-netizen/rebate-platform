// BR-TEXT-25 的三行取值。权限测试也从这里取键，避免默认文件缺键时漏测。
export const groups = {
  'agreements.type': {
    privacy: '隐私政策',
    agreement: '用户协议',
    labor_agreement: '劳务协议',
    sdk_list: 'SDK 清单',
    collect_list: '个人信息收集清单',
  },
  personal_data_copy_status: {
    pending: '排队中',
    running: '生成中',
    ready: '待交付',
    delivered: '已交付',
    failed: '失败',
    expired: '已过期',
    cancelled: '已取消',
  },
  personal_data_copy_delivery: {
    in_app_sms: '站内信 + 短信提取码',
    wecom_session: '企业微信会话',
  },
};

export const keys = Object.entries(groups).flatMap(([group, labels]) =>
  Object.keys(labels).map((code) => `admin_dict.${group}.${code}`),
);
