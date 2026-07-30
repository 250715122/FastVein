package demo;

public class FakeKafkaTemplate {
    public void send(String topic, String payload) {
        System.out.println(topic + ":" + payload);
    }
}
