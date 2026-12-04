const path = require('node:path')

module.exports = {
  apps: [
    {
      name: 'hermes-studio-runner',
      script: path.join(__dirname, 'dist', 'server', 'studio-runner.js'),
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 1500,
      kill_timeout: 8000,
      env: {
        NODE_ENV: 'production',
        HERMES_STUDIO_RUNNER_ROLE: 'daemon',
      },
    },
    {
      name: 'hermes-studio',
      script: path.join(__dirname, 'dist', 'server', 'index.js'),
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 1500,
      kill_timeout: 8000,
      env: {
        NODE_ENV: 'production',
        HERMES_STUDIO_RUNNER_ENABLED: '1',
      },
    },
  ],
}
