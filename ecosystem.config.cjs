// ============================================================
// ecosystem.config.cjs — PM2 进程配置
// ============================================================
// 重要架构约束: 房间状态 (seats / GameCore / restartReady / 战报缓存)
// 全部是**进程内存态单例**。cluster 多 worker = 多个互不相识的独立房间 ——
// 4 个不同 IP 的玩家会被分流到不同 worker, 永远无法同桌 (此前配置的
// exec_mode: 'cluster' + nginx ip_hash 只保证同一客户端回同一 worker,
// 不保证不同玩家落进同一 worker, 属于不可诊断的部署事故源)。
//
// 因此本进程必须单实例运行 (100 连接上限对单进程绰绰有余)。
// 若未来需要多进程: 必须先把房间状态外置 (如 Redis) 并按 roomId 路由,
// 详见 README「部署」一节的说明。
//
// 使用:
//   npm install -g pm2
//   pm2 start ecosystem.config.cjs
//   pm2 status
//   pm2 logs
//   pm2 stop all
//   pm2 delete all
// ============================================================
module.exports = {
  apps: [
    {
      name: 'queju-mahjong',
      script: 'server.ts',
      interpreter: 'node',
      // 单实例 fork: 房间状态为进程内存态, cluster 多实例会导致房间分裂
      // (架构级约束, 见文件头说明; 勿改回 cluster/'max')
      exec_mode: 'fork',
      instances: 1,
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
        MAX_CONNECTIONS: 100,
        // 跨机/公网部署必填: 逗号分隔的允许 Origin 白名单
        // 例: 'http://192.168.1.10:8080,https://mahjong.example.com'
        ALLOWED_ORIGINS: '',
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
