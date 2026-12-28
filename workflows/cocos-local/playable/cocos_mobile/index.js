System.register(['./application.js'], function () {
  'use strict';
  let Application;
  return {
    setters:[module => { Application = module.Application; }],
    execute() {
      return System.import('cc').then(cc => new Application().start(cc));
    }
  };
});
