System.register(['./assets/main/project.js', './src/chunks/bundle.js'], function (publish) {
  'use strict';
  let data, run;
  return {
    setters:[module => { data = module.data; }, module => { run = module.run; }],
    execute() {
      publish('Application', class Application {
        start(engine) {
          // The ad converter owns the final HTML. All project UI is mounted here.
          function child(parent, tag, id) {
            const current = document.getElementById(id);
            if (current) return current;
            const element = document.createElement(tag);
            element.id = id;
            parent.appendChild(element);
            return element;
          }
          const game = child(document.body, 'div', 'GameDiv');
          const container = child(game, 'div', 'Cocos3dGameContainer');
          const canvas = child(container, 'canvas', 'GameCanvas');
          if (!document.getElementById('cw-style'))
            child(document.head, 'style', 'cw-style').textContent = data.css;
          child(game, 'div', 'hud');
          const loading = child(document.body, 'div', 'loading');
          if (!document.getElementById('application-preloader'))
            child(loading, 'span', 'application-preloader').textContent = '正在加载…';
          canvas.width = Math.max(1, container.clientWidth);
          canvas.height = Math.max(1, container.clientHeight);
          window.CocosWeb = {engine, data};
          run();
        }
      });
    }
  };
});
