package demo;

/** 模拟 StarRocks 自研 HTTP Action(RestBaseAction 基类不在源码内,纯语法启发式识别)。 */
public class ShowProcAction extends RestBaseAction {

    public void execute(Object request, Object response) {
        new MailService().send("proc");
    }

    public void executeGet(Object request) {
    }

    void notAnEntry() {
    }
}
