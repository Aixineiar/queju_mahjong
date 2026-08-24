// ============================================================
// ecosystem.config.cjs — PM2 Cluster 配置 (M-12 修复)
// ============================================================
// PM2 cluster 模式利用多核 CPU, 每个 worker 独立 Node.js 实例
// WebSocket sticky session 需配合 nginx ip_hash (见 nginx.conf.example)
//
// 使用:
//   npm install -g pm2
//   pm2 start ecosystem.config.cjs
//   pm2 status
//   pm2 logs
//   pm2 stop all
//   pm2 delete all
//
// 注: WebSocket 长连接需要 sticky session, 不能简单 round-robin
// 推荐: nginx 前置负载均衡 + ip_hash (或自定义 roomId hash)
// ============================================================
module.exports = {
  apps: [
    {
      name: 'queju-mahjong',
      script: 'server.ts',
      interpreter: 'node',
      // M-12 修复: cluster 模式利用多核 (WebSocket 需 sticky session)
      exec_mode: 'cluster',
      instances: 'max', // 或指定数字如 2, 'max' = CPU 核数
      autorestart: true,
      max_restarts: 10,
      restart_delay: 3000,
      max_memory_restart: '500M',

      // 环境变量
      env: {
        NODE_ENV: 'production',
        PORT: 8080,
        LOG_LEVEL: 'info',
        LOG_FORMAT: 'json',
        MAX_CONNECTIONS: 200, // cluster 模式下每实例 200, 总并发 = 200 × instances
      },
      env_development: {
        NODE_ENV: 'development',
        LOG_LEVEL: 'debug',
        LOG_FORMAT: 'text',
      },
      env_test: {
        NODE_ENV: 'test',
        LOG_LEVEL: 'debug',
      },

      // 日志
      out_file: './logs/out.log',
      error_file: './logs/error.log',
      log_file: './logs/combined.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',

      // 监控
      monitoring: true,
    },
  ],
};
