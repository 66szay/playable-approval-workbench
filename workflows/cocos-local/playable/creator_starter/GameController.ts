import { _decorator, Component } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('GameController')
export class GameController extends Component {
    @property({displayName:'每秒转角', min:0, max:180})
    speed = 20;
    private offset = 0;
    private origin = 0;
    start() {
        const host = window as any;
        this.origin = this.node.eulerAngles.y;
        const path = 'game.speed';
        const descriptors = [{path, type:'number', label:'每秒转角', group:'物件动画', default:this.speed,
            mode:'live', target:{injector:'head-script'}, options:{min:0,max:180,step:1}}];
        const apply = (patch: Record<string, number>) => {
            const v = patch[path] ?? this.speed;
            if (!Number.isFinite(v) || v < 0 || v > 180) return false;
            this.speed = v;
            host.PcParamsReport = {version:2, descriptors, values:{[path]:v}};
            host.__PARAMS_BRIDGE__?.(host.PcParamsReport);
            try {
                if (host.top !== host && host.top.__PARAMS_BRIDGE__ !== host.__PARAMS_BRIDGE__)
                    host.top.__PARAMS_BRIDGE__?.(host.PcParamsReport);
            } catch { /* 跨域预览 */ }
            return true;
        };
        host.playableReviewParams = {get:(key:string) => key === path ? this.speed : undefined, apply};
        if (!apply(host.__PC_PARAMS__?.values || {})) apply({});
    }
    update(dt: number) {
        this.offset += dt * this.speed;
        const e = this.node.eulerAngles;
        this.node.setRotationFromEuler(e.x, this.origin + this.offset, e.z);
    }
}
