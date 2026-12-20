const config = require('../config')
module.exports = config.demo ? Object.assign({ demo: true }, require('./demo')) : require('./remote')
